import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { act, createElement as h } from 'react';
import { AxiosError } from 'axios';
import { Window } from 'happy-dom';
import { createSourceLoader } from './load-api-module.mjs';

const require = createRequire(import.meta.url);
const { ChakraProvider } = require('@chakra-ui/react');
const { MemoryRouter } = require('react-router-dom');

function setup(t, role) {
  for (const key of ['localStorage', 'sessionStorage']) {
    if (globalThis[key]) continue;
    globalThis[key] = { getItem: () => null };
    t.after(() => { delete globalThis[key]; });
  }
  const load = createSourceLoader({ runtimeEnv: { VITE_UCENTRALSEC_URL: 'https://owsec.example.test' } });
  const { axiosSec, setApiToken } = load('api/client');
  const { queryClient } = load('api/queryClient');
  const { useAuthStore } = load('stores/authStore');
  const user = { id: 'signed-in', email: 'operator@example.test', userRole: role, name: 'Operator' };
  const session = { user, token: 'test-token', isAuthenticated: true, isInitialized: true };
  useAuthStore.setState(session);
  setApiToken(session.token);
  t.after(() => queryClient.clear());
  return {
    axiosSec, queryClient, session, user, useAuthStore, load,
    profile: load('api/profile'), keys: load('api/profileApiKeys'), mfa: load('api/profileMfa'),
  };
}

for (const role of ['root', 'csr']) {
  test(`${role} updates only their own profile and applies the OWSEC PUT response`, async (t) => {
    const { axiosSec, user, useAuthStore, profile } = setup(t, role);
    const updated = { ...user, name: 'Updated name', description: 'Updated description' };
    const calls = [];
    axiosSec.defaults.adapter = async (config) => {
      assert.equal(config.headers.Authorization, 'Bearer test-token');
      calls.push([config.method, config.url, config.data && JSON.parse(config.data)]);
      return { status: 200, data: updated, config };
    };
    await profile.updateOwnProfile({
      name: updated.name, description: updated.description, id: 'another-id', userRole: 'admin', suspended: true,
    });
    assert.deepEqual(calls, [
      ['put', 'user/signed-in', { name: updated.name, description: updated.description }],
    ]);
    assert.deepEqual(useAuthStore.getState().user, updated);
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((finish) => { resolve = finish; });
  return { promise, resolve };
}

async function mountProfileViews(t, load, children) {
  const window = new Window();
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    ResizeObserver: window.ResizeObserver,
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { createRoot } = require('react-dom/client');
  const { system } = load('theme');
  const host = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => { root.unmount(); });
    await window.happyDOM.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  await act(async () => {
    root.render(h(ChakraProvider, { value: system }, h(MemoryRouter, null, children)));
  });
  return window.document;
}

test('profile saves finish in order and a stale GET cannot roll back the header or MFA badge', async (t) => {
  const { axiosSec, user, useAuthStore, profile, mfa, load } = setup(t, 'admin');
  const oldReadStarted = deferred();
  const oldRead = deferred();
  const nameWriteStarted = deferred();
  const nameWrite = deferred();
  const disabled = { enabled: false, method: 'email' };
  const enabled = { enabled: true, method: 'email' };
  const oldProfile = { ...user, userTypeProprietaryInfo: { mfa: disabled, mobiles: [] } };
  const renamed = { ...oldProfile, name: 'Updated operator' };
  const latest = { ...renamed, userTypeProprietaryInfo: { mfa: enabled, mobiles: [] } };
  useAuthStore.setState({ user: oldProfile });
  const requests = [];
  let readCount = 0;
  axiosSec.defaults.adapter = async (config) => {
    requests.push([config.method, config.url]);
    if (config.method === 'get') {
      readCount++;
      if (readCount > 1) return { status: 200, data: latest, config };
      oldReadStarted.resolve();
      await oldRead.promise;
      return { status: 200, data: oldProfile, config };
    }
    const payload = JSON.parse(config.data);
    if (payload.name) {
      nameWriteStarted.resolve();
      await nameWrite.promise;
      return { status: 200, data: renamed, config };
    }
    assert.deepEqual(payload, { userTypeProprietaryInfo: { mfa: enabled } });
    return { status: 200, data: latest, config };
  };

  const refresh = useAuthStore.getState().fetchProfile();
  await oldReadStarted.promise;
  const overlappingRefresh = useAuthStore.getState().fetchProfile();
  const nameSave = profile.updateOwnProfile({ name: renamed.name, description: '' });
  await nameWriteStarted.promise;
  const mfaSave = mfa.updateOwnMfa({ method: 'email' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [['get', 'oauth2?me=true'], ['put', 'user/signed-in']]);

  nameWrite.resolve();
  assert.deepEqual(await nameSave, renamed);
  assert.deepEqual(await mfaSave, latest);
  assert.deepEqual(requests, [
    ['get', 'oauth2?me=true'], ['put', 'user/signed-in'], ['put', 'user/signed-in'],
  ]);
  assert.deepEqual(await useAuthStore.getState().fetchProfile(), latest);
  oldRead.resolve();
  assert.deepEqual(await refresh, latest);
  assert.deepEqual(await overlappingRefresh, latest);
  assert.equal(readCount, 2);

  const { Header } = load('layout/Header');
  const { ProfileMfaSettings } = load('pages/Profile/ProfileMfaSettings');
  const document = await mountProfileViews(t, load, h('div', null,
    h(Header), h(ProfileMfaSettings, { user: useAuthStore.getState().user })));
  assert.match(document.querySelector('header').textContent, /Updated operator/);
  assert.ok(document.querySelector('button[aria-label="Deactivate Email MFA"]'));
});

test('MFA confirmation checks the returned method, enabled state and primary SMS number', () => {
  const { isMfaChangeConfirmed } = createSourceLoader()('api/profileMfa');
  const profile = (enabled, method, ...numbers) => ({
    userTypeProprietaryInfo: { mfa: { enabled, method }, mobiles: numbers.map((number) => ({ number })) },
  });
  const phone = '+12025550123';
  const otherPhone = '+12025550124';
  for (const method of ['email', 'authenticator']) {
    assert.equal(isMfaChangeConfirmed({ method }, profile(true, method)), true);
    assert.equal(isMfaChangeConfirmed({ method }, profile(false, method)), false);
    assert.equal(isMfaChangeConfirmed({ method }, profile(true, 'sms', phone)), false);
  }
  assert.equal(isMfaChangeConfirmed({ method: 'sms', phone }, profile(true, 'sms', phone)), true);
  assert.equal(isMfaChangeConfirmed({ method: 'sms', phone }, profile(true, 'sms', otherPhone, phone)), false);
  assert.equal(isMfaChangeConfirmed({ method: 'sms', phone }, profile(true, 'sms')), false);
  assert.equal(isMfaChangeConfirmed({ method: 'sms', phone }, profile(false, 'sms', phone)), false);
  assert.equal(isMfaChangeConfirmed({ method: 'sms', phone }, profile(true, 'email', phone)), false);
  assert.equal(isMfaChangeConfirmed({ method: '' }, profile(false, 'email')), true);
  assert.equal(isMfaChangeConfirmed({ method: '' }, profile(true, 'email')), false);
  assert.equal(isMfaChangeConfirmed({ method: '' }, { userTypeProprietaryInfo: {} }), false);
  assert.equal(isMfaChangeConfirmed({ method: 'email' }, null), false);
});

for (const { scenario, disable, response, expected, error } of [
  { scenario: 'confirmed activation', response: { enabled: true, method: 'email' },
    expected: ['success', 'Email MFA enabled.'] },
  { scenario: 'mismatched activation', response: { enabled: true, method: 'authenticator' },
    expected: ['warning', 'MFA change could not be confirmed.'] },
  { scenario: 'missing user response', expected: ['warning', 'MFA change could not be confirmed.'] },
  { scenario: 'confirmed deactivation with the previous method', disable: true,
    response: { enabled: false, method: 'email' }, expected: ['success', 'Multi-factor authentication disabled.'] },
  { scenario: 'rejected change', error: 'Email MFA is not available.' },
]) {
  test(`MFA feedback for ${scenario} follows OWSEC's PUT response`, async (t) => {
    const { axiosSec, user, useAuthStore, load } = setup(t, 'admin');
    useAuthStore.setState({ user: { ...user, userTypeProprietaryInfo: { mfa: { enabled: Boolean(disable), method: 'email' } } } });
    const { ProfileMfaSettings } = load('pages/Profile/ProfileMfaSettings');
    const { toaster } = load('components/ui/toaster');
    const notifications = [];
    t.mock.method(toaster, 'success', ({ title }) => { notifications.push(['success', title]); });
    t.mock.method(toaster, 'warning', ({ title }) => { notifications.push(['warning', title]); });
    const requests = [];
    axiosSec.defaults.adapter = async (config) => {
      requests.push([config.method, config.url]);
      if (error) {
        throw new AxiosError('Request rejected', AxiosError.ERR_BAD_REQUEST, config, null, {
          status: 400, data: { ErrorDescription: error }, config,
        });
      }
      const data = response ? { ...user, userTypeProprietaryInfo: { mfa: response } } : undefined;
      return { status: 200, data, config };
    };

    function Settings() {
      const current = useAuthStore((state) => state.user);
      return h(ProfileMfaSettings, { user: current });
    }
    const document = await mountProfileViews(t, load, h(Settings));
    const action = document.querySelector(`button[aria-label="${disable ? 'Deactivate' : 'Activate'} Email MFA"]`);
    await act(async () => { action.click(); });
    const form = document.querySelector('[role="dialog"] form');
    assert.ok(form);
    await act(async () => { form.requestSubmit(); });

    assert.deepEqual(notifications, expected ? [expected] : []);
    assert.deepEqual(requests, [['put', 'user/signed-in']]);
    if (error) {
      assert.equal(document.querySelector('[role="alert"]').textContent, error);
      assert.ok(document.querySelector('[role="dialog"] form'));
    } else if (response) {
      assert.deepEqual(useAuthStore.getState().user.userTypeProprietaryInfo.mfa, response);
    }
  });
}

test('a refresh requested during a failed write waits for the next queued save', async (t) => {
  const { axiosSec, user, useAuthStore, profile } = setup(t, 'admin');
  const writeStarted = deferred();
  const firstWrite = deferred();
  const updated = { ...user, notes: [{ note: 'Next save', created: 42 }] };
  const methods = [];
  axiosSec.defaults.adapter = async (config) => {
    methods.push(config.method);
    if (config.method === 'put' && JSON.parse(config.data).name) {
      writeStarted.resolve();
      await firstWrite.promise;
      throw new AxiosError('Write rejected', AxiosError.ERR_BAD_REQUEST, config, null, {
        status: 400, data: { ErrorDescription: 'Write rejected.' }, config,
      });
    }
    return { status: 200, data: updated, config };
  };

  const failed = assert.rejects(profile.updateOwnProfile({ name: 'Rejected', description: '' }), /Write rejected/);
  await writeStarted.promise;
  const refresh = useAuthStore.getState().fetchProfile();
  const nextSave = profile.addOwnProfileNote('Next save');
  assert.deepEqual(methods, ['put']);
  firstWrite.resolve();
  await failed;
  assert.deepEqual(await nextSave, updated);
  assert.deepEqual(await refresh, updated);
  assert.deepEqual(methods, ['put', 'put', 'get']);
});

test('switching sessions drops a late response and prevents a queued write from being sent', async (t) => {
  const { axiosSec, session, user, useAuthStore, profile } = setup(t, 'admin');
  const writeStarted = deferred();
  const write = deferred();
  const requests = [];
  axiosSec.defaults.adapter = async (config) => {
    requests.push([config.url, config.headers.Authorization]);
    writeStarted.resolve();
    await write.promise;
    return { status: 200, data: { ...user, name: 'Old session update' }, config };
  };
  const active = profile.updateOwnProfile({ name: 'Old session update', description: '' });
  await writeStarted.promise;
  const queued = assert.rejects(profile.addOwnProfileNote('Old session note'), /Your session changed/);
  const newUser = { ...user, id: 'new-account', name: 'Other operator' };
  useAuthStore.setState({ ...session, token: 'new-token', user: newUser });
  write.resolve();
  assert.equal(await active, null);
  await queued;
  assert.deepEqual(requests, [['user/signed-in', 'Bearer test-token']]);
  assert.deepEqual(useAuthStore.getState().user, newUser);
});

test('password change submits only the replacement password and preserves OWSEC failures', async (t) => {
  const { axiosSec, useAuthStore, user, profile } = setup(t, 'admin');
  let accepted = false;
  let reads = 0;
  axiosSec.defaults.adapter = async (config) => {
    if (config.method === 'get') {
      reads++;
      return { status: 200, data: user, config };
    }
    assert.equal(config.url, 'user/signed-in');
    assert.deepEqual(JSON.parse(config.data), { currentPassword: 'Replacement1!' });
    if (!accepted) {
      throw new AxiosError('Password rejected', AxiosError.ERR_BAD_REQUEST, config, null, {
        status: 400, data: { ErrorDescription: 'Password rejected.' }, config,
      });
    }
    return { status: 200, data: user, config };
  };
  await assert.rejects(profile.changeOwnPassword('Replacement1!'), /Password rejected/);
  assert.equal(reads, 0);
  accepted = true;
  await profile.changeOwnPassword('Replacement1!');
  assert.equal(reads, 0);
  assert.equal(useAuthStore.getState().token, 'test-token');
});

test('avatar changes refresh the session and invalidate the avatar even when its marker stays unchanged', async (t) => {
  const { axiosSec, queryClient, useAuthStore, user, profile } = setup(t, 'csr');
  let marker = '1';
  let uploadError = 13;
  const key = ['avatar', user.id, marker];
  queryClient.setQueryData(key, 'cached-avatar');
  axiosSec.defaults.adapter = async (config) => {
    if (config.method === 'get') {
      assert.equal(config.url, 'oauth2?me=true');
      return { status: 200, data: { ...user, avatar: marker }, config };
    }
    assert.equal(config.url, 'avatar/signed-in');
    if (config.method === 'post') {
      assert.equal(config.data.get('file').name, 'avatar.png');
      return { status: 200, data: { errorCode: uploadError, errorText: 'Avatar upload could not complete.' }, config };
    }
    assert.equal(config.method, 'delete');
    marker = '';
    return { status: 200, data: {}, config };
  };
  const file = new File(['profile picture'], 'avatar.png', { type: 'image/png' });
  await assert.rejects(profile.uploadOwnAvatar(file), /Avatar upload could not complete/);
  assert.equal(queryClient.getQueryState(key).isInvalidated, false);
  uploadError = 0;
  await profile.uploadOwnAvatar(file);
  assert.equal(useAuthStore.getState().user.avatar, '1');
  assert.equal(queryClient.getQueryState(key).isInvalidated, true);
  await profile.removeOwnAvatar();
  assert.equal(useAuthStore.getState().user.avatar, '');
});

test('an unauthenticated write is blocked and an OWSEC denial does not refresh the profile', async (t) => {
  const { axiosSec, session, useAuthStore, profile } = setup(t, 'csr');
  let calls = 0;
  axiosSec.defaults.adapter = async (config) => {
    calls++;
    throw new AxiosError('Access denied', AxiosError.ERR_BAD_REQUEST, config, null, {
      status: 403, data: { ErrorCode: 7 }, config,
    });
  };
  useAuthStore.setState({ isAuthenticated: false });
  await assert.rejects(profile.updateOwnProfile({ name: 'New name', description: '' }), /Sign in again/);
  assert.equal(calls, 0);
  useAuthStore.setState(session);
  await assert.rejects(profile.updateOwnProfile({ name: 'New name', description: '' }), /Access denied/);
  assert.equal(calls, 1);
  assert.equal(useAuthStore.getState().user.name, 'Operator');
});

test('profile notes use the server author and date returned by the write', async (t) => {
  const { axiosSec, user, useAuthStore, profile } = setup(t, 'admin');
  const notes = [{ note: 'Updated deployment notes', created: 1760000000, createdBy: user.email }];
  const calls = [];
  axiosSec.defaults.adapter = async (config) => {
    calls.push([config.method, config.url, config.data && JSON.parse(config.data)]);
    return { config, status: 200, data: { ...user, notes } };
  };
  await profile.addOwnProfileNote(notes[0].note);
  assert.deepEqual(calls, [
    ['put', 'user/signed-in', { notes: [{ note: notes[0].note, created: 0 }] }],
  ]);
  assert.deepEqual(useAuthStore.getState().user.notes, notes);
});

test('API key listing returns the signed-in user’s keys and values without caching them', async (t) => {
  const { axiosSec, queryClient, keys, useAuthStore } = setup(t, 'csr');
  const entry = {
    id: 'test-key', userUuid: 'signed-in', name: 'deploy', description: 'Deployment key',
    expiresOn: 1900000000, lastUse: 0, apiKey: 'fixture-secret', salt: 'fixture-salt',
  };
  let requests = 0;
  axiosSec.defaults.adapter = async (config) => {
    requests++;
    assert.equal(config.method, 'get');
    assert.equal(config.url, 'apiKey/signed-in');
    return { config, status: 200, data: { apiKeys: [entry, { ...entry, userUuid: 'other-user' }] } };
  };
  const result = await keys.listOwnApiKeys();
  assert.deepEqual(result, [{
    id: entry.id, name: entry.name, description: entry.description, expiresOn: entry.expiresOn, lastUse: 0,
    apiKey: entry.apiKey,
  }]);
  assert.deepEqual(queryClient.getQueryCache().getAll(), []);
  useAuthStore.setState({ isAuthenticated: false });
  await assert.rejects(keys.listOwnApiKeys(), /Sign in again/);
  assert.equal(requests, 1);
});

test('API key create, description update, and revoke match the OWSEC contract', async (t) => {
  const { axiosSec, keys } = setup(t, 'admin');
  const calls = [];
  const expiresOn = 1900000000;
  axiosSec.defaults.adapter = async (config) => {
    assert.equal(config.url, 'apiKey/signed-in');
    calls.push([config.method, config.params, config.data && JSON.parse(config.data)]);
    return { config, status: 200, data: { id: 'test-key', name: 'deploy', apiKey: 'fixture-secret' } };
  };
  const created = await keys.createOwnApiKey({ name: 'Deploy', description: '', expiresOn, userUuid: 'other-user' });
  assert.deepEqual(created, { name: 'deploy', value: 'fixture-secret' });
  await keys.updateOwnApiKey('test-key', 'New description');
  await keys.revokeOwnApiKey('test-key');
  assert.deepEqual(calls, [
    ['post', undefined, { userUuid: 'signed-in', name: 'Deploy', description: '', expiresOn }],
    ['put', { keyUuid: 'test-key' }, { id: 'test-key', userUuid: 'signed-in', description: 'New description' }],
    ['delete', { keyUuid: 'test-key' }, undefined],
  ]);
});

test('authenticator setup reads OWSEC’s QR and follows its verification stages before enabling MFA', async (t) => {
  const { axiosSec, mfa, user, useAuthStore } = setup(t, 'csr');
  const requests = [];
  const config = { enabled: true, method: 'authenticator' };
  axiosSec.defaults.adapter = async (request) => {
    requests.push([request.method, request.url, request.params]);
    const { url, method, params } = request;
    let data;
    if (url === 'totp' && method === 'get') {
      assert.equal(request.responseType, 'blob');
      data = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' });
    } else if (url === 'totp') {
      assert.deepEqual(JSON.parse(request.data), {});
      data = params.index === 1 ? { nextIndex: 2, moreCodes: true } : { nextIndex: 2, moreCodes: false };
    } else {
      assert.deepEqual(JSON.parse(request.data), { userTypeProprietaryInfo: { mfa: config } });
      data = { ...user, userTypeProprietaryInfo: { mfa: config, authenticatorSecret: 'test-only-secret' } };
    }
    return { config: request, status: 200, data };
  };
  assert.equal((await mfa.startAuthenticatorEnrollment()).type, 'image/svg+xml');
  assert.deepEqual(await mfa.verifyAuthenticatorCode(1, '012345'), { nextIndex: 2, moreCodes: true });
  assert.deepEqual(await mfa.verifyAuthenticatorCode(2, '654321'), { nextIndex: 2, moreCodes: false });
  const updated = await mfa.updateOwnMfa({ method: 'authenticator' });
  assert.deepEqual(requests, [
    ['get', 'totp', { reset: true }],
    ['put', 'totp', { index: 1, value: '012345' }],
    ['put', 'totp', { index: 2, value: '654321' }],
    ['put', 'user/signed-in', undefined],
  ]);
  assert.deepEqual(updated.userTypeProprietaryInfo.mfa, config);
  assert.equal(useAuthStore.getState().user.userTypeProprietaryInfo.authenticatorSecret, undefined);
});

test('SMS verification sends and checks the phone code, then SMS, email and deactivation send only MFA fields', async (t) => {
  const { axiosSec, mfa, user } = setup(t, 'admin');
  const requests = [];
  const phone = '+12025550123';
  axiosSec.defaults.adapter = async (request) => {
    requests.push([request.method, request.url, request.params, request.data && JSON.parse(request.data)]);
    return { config: request, status: 200, data: user };
  };
  await mfa.sendPhoneVerificationCode(phone);
  await mfa.verifyPhoneCode(phone, '000123');
  await mfa.updateOwnMfa({ method: 'sms', phone });
  await mfa.updateOwnMfa({ method: 'email' });
  await mfa.updateOwnMfa({ method: '' });
  assert.deepEqual(requests.filter(([method]) => method !== 'get'), [
    ['post', 'sms', { validateNumber: true }, { to: phone }],
    ['post', 'sms', { completeValidation: true, validationCode: '000123' }, { to: phone }],
    ['put', 'user/signed-in', undefined, {
      userTypeProprietaryInfo: { mfa: { enabled: true, method: 'sms' }, mobiles: [{ number: phone }] },
    }],
    ['put', 'user/signed-in', undefined, { userTypeProprietaryInfo: { mfa: { enabled: true, method: 'email' } } }],
    ['put', 'user/signed-in', undefined, { userTypeProprietaryInfo: { mfa: { enabled: false, method: '' } } }],
  ]);
});

test('SMS verification rejects an OWSEC error so the caller can retry without saving MFA', async (t) => {
  const { axiosSec, mfa } = setup(t, 'csr');
  const methods = [];
  axiosSec.defaults.adapter = async (request) => {
    methods.push(request.method);
    throw new AxiosError('Code and number could not be validated', AxiosError.ERR_BAD_REQUEST, request, null, {
      status: 400, data: { ErrorCode: 1057 }, config: request,
    });
  };
  await assert.rejects(mfa.verifyPhoneCode('+12025550123', '000123'), /could not be validated/);
  assert.deepEqual(methods, ['post']);
});

test('OWSEC SMS errors show the service description when details contain only the HTTP method', () => {
  const { getApiErrorMessage } = createSourceLoader()('api/errors');
  const error = new AxiosError('Bad request', AxiosError.ERR_BAD_REQUEST, undefined, null, {
    status: 400,
    data: {
      ErrorCode: 400,
      ErrorDescription: '1084: SMS is not enabled in the security service.',
      ErrorDetails: 'POST',
    },
  });
  assert.equal(getApiErrorMessage(error), 'SMS is not enabled in the security service.');
  error.response.data.ErrorDetails = 'SMS provider unavailable.';
  assert.equal(getApiErrorMessage(error), 'SMS provider unavailable.');
});
