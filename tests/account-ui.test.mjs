import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { AxiosError } from 'axios';
import { Window } from 'happy-dom';
import { build } from 'vite';

const rootDir = path.resolve(import.meta.dirname, '..');
const buildDir = await mkdtemp(path.join(rootDir, 'node_modules', '.account-ui-test-'));
const window = new Window({ url: 'http://localhost/#/login' });
for (const key of [
  'document', 'HTMLElement', 'Element', 'ShadowRoot', 'Node', 'Event', 'CustomEvent',
  'MutationObserver', 'ResizeObserver', 'getComputedStyle',
  'localStorage', 'sessionStorage', 'navigator',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.window = window;
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
process.env.NODE_ENV = 'test';

after(async () => {
  await window.happyDOM.close();
  await rm(buildDir, { recursive: true, force: true });
});

// Bundle the real components with the app's JSX and aliases, as in the Dashboard UI tests.
const { output } = await build({
  root: rootDir,
  mode: 'test',
  logLevel: 'error',
  build: { ssr: path.join(import.meta.dirname, 'fixtures', 'account-ui-test-entry.ts'), write: false },
});
const entry = output.find((chunk) => chunk.type === 'chunk' && chunk.isEntry);
const bundlePath = path.join(buildDir, entry.fileName);
await writeFile(bundlePath, entry.code);
const { LoginPage, UsersPage, Toaster, toaster, axiosSec, setApiToken, queryClient, useAuthStore, useUsersUiStore, system } =
  await import(pathToFileURL(bundlePath));
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ChakraProvider } = await import('@chakra-ui/react');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter } = await import('react-router-dom');

const operator = { id: 'operator', name: 'Operator', email: 'operator@example.test', userRole: 'admin' };
const managedUser = {
  id: 'managed', name: 'Managed User', email: 'managed@example.test', userRole: 'csr',
  createdBy: operator.id, suspended: false, validated: true,
  userTypeProprietaryInfo: { mfa: { enabled: true, method: 'authenticator' } },
};
const originalPassword = 'Temporary1!';
const replacement = 'Replacement2!';

async function until(verify) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      return verify();
    } catch (error) {
      if (attempt === 99) throw error;
      await act(async () => { await delay(10); });
    }
  }
}

async function mount(t, Page, respond, { actor = null, target } = {}) {
  const host = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(host);
  const requests = [];
  const adapter = axiosSec.defaults.adapter;
  const defaults = queryClient.getDefaultOptions();
  const removedQueries = new Set();
  const unsubscribe = queryClient.getQueryCache().subscribe(({ type, query }) => {
    if (type === 'removed') removedQueries.add(query);
  });
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0, gcTime: Infinity },
    mutations: { ...defaults.mutations, gcTime: Infinity },
  });
  useAuthStore.setState({ user: actor, isAuthenticated: Boolean(actor) });
  useUsersUiStore.setState({ selectedUserId: target?.id ?? null });
  axiosSec.defaults.adapter = async (config) => {
    const request = {
      url: config.url,
      method: config.method,
      params: config.params,
      body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
    };
    requests.push(request);
    const { status = 200, data } = await respond(request);
    const response = { status, data, config, headers: {} };
    if (status >= 400) throw new AxiosError('Request rejected', AxiosError.ERR_BAD_REQUEST, config, null, response);
    return response;
  };

  t.after(async () => {
    await act(async () => {
      toaster.remove();
      root.unmount();
    });
    host.remove();
    queryClient.clear();
    unsubscribe();
    // A 403 can remove a query before the component unmounts. Clear its GC timer
    // again after the corresponding observer has detached.
    for (const query of removedQueries) query.destroy();
    queryClient.setDefaultOptions(defaults);
    axiosSec.defaults.adapter = adapter;
    setApiToken(null);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useUsersUiStore.getState().resetUsersUiState();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  await act(async () => {
    root.render(h(ChakraProvider, { value: system },
      h(QueryClientProvider, { client: queryClient },
        h(MemoryRouter, { initialEntries: [actor ? '/users' : '/login'] }, h(Page), h(Toaster)))));
  });
  return { host, requests };
}

const button = (label, scope = window.document) => [...scope.querySelectorAll('button')]
  .find((element) => (element.getAttribute('aria-label') || element.textContent.trim()) === label);
const getButton = (label, scope) => {
  const element = button(label, scope);
  assert.ok(element, `Expected button: ${label}`);
  return element;
};
const click = async (label, scope) => {
  const element = getButton(label, scope);
  assert.equal(element.disabled, false, `Expected enabled button: ${label}`);
  await act(async () => { element.click(); });
};
const enter = async (input, value) => {
  assert.ok(input);
  await act(async () => {
    // Drive the controlled input through React's change listener.
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};
const dialog = () => window.document.querySelector('[role=alertdialog][data-state=open]');
const alertText = (host) => [...host.querySelectorAll('[role=alert]')].map((element) => element.textContent).join(' ');

async function startLogin(host) {
  await enter(host.querySelector('input[type=text]'), operator.email);
  await enter(host.querySelector('input[type=password]'), originalPassword);
  await click('Sign In', host);
}

test('required password change renders validation and OWSEC rejection messages', async (t) => {
  const { host, requests } = await mount(t, LoginPage, ({ url, body }) => {
    if (url === 'oauth2?requirements=true') return { data: { passwordPattern: '^.{12,}$' } };
    assert.equal(url, 'oauth2');
    if (!body.newPassword) {
      assert.deepEqual(body, { userId: operator.email, password: originalPassword });
      return { status: 403, data: { ErrorCode: 1, ErrorDetails: 'POST', ErrorDescription: '1: Password change required.' } };
    }
    return { status: 403, data: { ErrorCode: 3, ErrorDetails: 'POST', ErrorDescription: '3: Password already used.' } };
  });

  await startLogin(host);
  await until(() => assert.equal(getButton('Change password', host).disabled, false));
  assert.match(host.querySelector('h1').textContent, /Change your password/);
  const [password, confirmation] = host.querySelectorAll('input[autocomplete=new-password]');
  await enter(password, 'Short1!');
  await enter(confirmation, 'Short1!');
  await click('Change password', host);
  assert.match(alertText(host), /meets the password policy/);
  await enter(password, replacement);
  await click('Change password', host);
  assert.match(alertText(host), /Passwords must match/);
  assert.equal(requests.filter(({ url }) => url === 'oauth2').length, 1);

  await enter(confirmation, replacement);
  await click('Change password', host);
  await until(() => assert.match(alertText(host), /Password already used\./));
  assert.ok(button('Change password', host));
  assert.deepEqual(requests.filter(({ url }) => url === 'oauth2').at(-1).body, {
    userId: operator.email, password: originalPassword, newPassword: replacement,
  });

  await click('Back to sign in', host);
  assert.equal(host.querySelector('input[type=password]').value, '');
  assert.ok(button('Sign In', host));
  assert.equal(alertText(host), '');
});

test('pending email verification renders its sign-in guidance', async (t) => {
  const { host } = await mount(t, LoginPage, () => ({
    status: 403,
    data: { ErrorCode: 4, ErrorDetails: 'POST', ErrorDescription: '4: Username pending verification.' },
  }));
  await startLogin(host);
  await until(() => assert.match(alertText(host), /Verify your email before signing in/));
  assert.ok(button('Sign In', host));
  assert.equal(button('Change password', host), undefined);
});

test('MFA rejection leaves the code form available and Back to sign in clears the password', async (t) => {
  const { host } = await mount(t, LoginPage, ({ url, body }) => {
    if (url === 'oauth2') return { data: { uuid: 'challenge', method: 'authenticator' } };
    assert.equal(url, 'oauth2?completeMFAChallenge=true');
    assert.deepEqual(body, { uuid: 'challenge', answer: '000000' });
    return { status: 403, data: { ErrorCode: 12, ErrorDetails: 'POST', ErrorDescription: '12: MFA failure.' } };
  });

  await startLogin(host);
  await until(() => assert.match(host.textContent, /Two-Factor Authentication/));
  await enter(host.querySelector('input[placeholder="123456"]'), '000000');
  await click('Verify & Continue', host);
  await until(() => assert.match(alertText(host), /Access denied/));
  assert.equal(getButton('Verify & Continue', host).disabled, false);
  await click('Back to sign in', host);
  assert.ok(button('Sign In', host));
  assert.equal(host.querySelector('input[type=password]').value, '');
  assert.equal(alertText(host), '');
});

async function mountUsers(t, actor, target = managedUser, respondToWrite) {
  const app = await mount(t, UsersPage, (request) => {
    if (request.url.startsWith('users?')) return { data: { users: [target] } };
    if (request.url === 'oauth2?requirements=true') return { data: { passwordPattern: '^.{12,}$' } };
    assert.ok(respondToWrite, `Unexpected OWSEC request: ${request.method} ${request.url}`);
    return respondToWrite(request);
  }, { actor, target });
  await until(() => assert.ok(app.host.textContent.includes(
    actor.id === target.id ? 'No users in directory' : target.email,
  )));
  return app;
}

for (const { description, actor, target, visible } of [
  { description: 'ROOT managing another account', actor: { ...operator, userRole: 'root' }, visible: true },
  { description: 'ADMIN managing a non-ROOT account they created', actor: operator, visible: true },
  { description: 'ADMIN viewing someone else’s account', actor: operator, target: { ...managedUser, createdBy: 'other-admin' }, visible: false },
  { description: 'ADMIN viewing a ROOT account', actor: operator, target: { ...managedUser, userRole: 'root' }, visible: false },
  { description: 'CSR viewing an account', actor: { ...operator, userRole: 'csr' }, visible: false },
  { description: 'ROOT viewing their own account', actor: { ...operator, userRole: 'root' }, target: { ...operator, userRole: 'root' }, visible: false },
]) {
  test(`user actions visibility for ${description}`, async (t) => {
    const { host } = await mountUsers(t, actor, target);
    assert.equal(Boolean(button('User actions', host)), visible);
  });
}

async function getResetMfaItem() {
  await click('User actions');
  return until(() => {
    const activeMenu = window.document.querySelector('[role=menu][data-state=open]');
    const element = [...(activeMenu?.querySelectorAll('[role=menuitem]') ?? [])]
      .find((node) => node.textContent.trim() === 'Reset MFA');
    assert.ok(element, 'Expected Reset MFA in the open menu');
    return element;
  });
}

async function openResetMfa() {
  const item = await getResetMfaItem();
  assert.notEqual(item.getAttribute('aria-disabled'), 'true');
  await act(async () => {
    item.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
  });
  await until(() => assert.ok(item.hasAttribute('data-highlighted'), 'Expected Reset MFA to be selected'));
  await act(async () => { item.click(); });
  return until(() => {
    const activeDialog = dialog();
    assert.ok(activeDialog, 'Expected Reset MFA confirmation');
    return activeDialog;
  });
}

for (const { description, info, enabled } of [
  { description: 'no MFA data', info: undefined, enabled: false },
  { description: 'MFA off, no method or mobiles', info: { mfa: { enabled: false, method: '' }, mobiles: [] }, enabled: false },
  { description: 'a registered mobile with MFA off', info: { mfa: { enabled: false }, mobiles: [{ number: '+12025550123' }] }, enabled: true },
  { description: 'a configured method with MFA off', info: { mfa: { enabled: false, method: 'email' } }, enabled: true },
]) {
  test(`Reset MFA eligibility for ${description}`, async (t) => {
    const { requests } = await mountUsers(t, operator, { ...managedUser, userTypeProprietaryInfo: info });
    const item = await getResetMfaItem();
    assert.equal(item.getAttribute('aria-disabled') === 'true', !enabled);
    if (!enabled) {
      await act(async () => { item.click(); });
      assert.equal(dialog(), null);
      assert.equal(requests.filter(({ method }) => method === 'put').length, 0);
    }
  });
}

test('cancelling Reset MFA closes the confirmation without a write', async (t) => {
  const { requests } = await mountUsers(t, operator);
  const confirmation = await openResetMfa();
  assert.match(confirmation.textContent, /remove all registered mobile numbers/);
  await click('Cancel', confirmation);
  await until(() => assert.equal(dialog(), null));
  assert.equal(requests.filter(({ method }) => method === 'put').length, 0);
});

test('Reset MFA blocks a second confirmation while the request is pending and shows a denial', async (t) => {
  let respondToReset;
  const resetResponse = new Promise((resolve) => { respondToReset = resolve; });
  const { requests } = await mountUsers(t, operator, managedUser, () => resetResponse);
  const confirmation = await openResetMfa();
  const submit = getButton('Reset MFA', confirmation);
  await act(async () => { submit.click(); });
  await until(() => assert.equal(submit.disabled, true));
  await act(async () => { submit.click(); });
  assert.deepEqual(requests.filter(({ method }) => method === 'put'), [{
    url: 'user/managed', method: 'put', params: { resetMFA: true }, body: {},
  }]);

  await act(async () => {
    respondToReset({ status: 403, data: { ErrorCode: 7, ErrorDescription: 'Access denied.' } });
  });
  await until(() => {
    assert.match(window.document.body.textContent, /User action failed/);
    assert.match(window.document.body.textContent, /Access denied/);
  });
  assert.equal(requests.filter(({ method }) => method === 'put').length, 1);
});
