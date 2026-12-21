import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import axios, { AxiosError } from 'axios';
import { Window } from 'happy-dom';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const buildDir = await mkdtemp(path.join(root, 'node_modules', '.login-test-'));
const window = new Window({ url: 'http://localhost/' });
globalThis.window = window;
globalThis.localStorage = window.localStorage;
globalThis.sessionStorage = window.sessionStorage;

let respond;
const originalAdapter = axios.defaults.adapter;
axios.defaults.adapter = async (config) => {
  const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  const { status = 200, data } = respond(config.url, body);
  const response = { config, status, data, headers: {} };
  if (status >= 400) throw new AxiosError('Request rejected', AxiosError.ERR_BAD_REQUEST, config, null, response);
  return response;
};

after(async () => {
  axios.defaults.adapter = originalAdapter;
  await window.happyDOM.close();
  await rm(buildDir, { recursive: true, force: true });
});

const { output } = await build({
  root,
  mode: 'test',
  logLevel: 'error',
  build: { ssr: path.join(root, 'src/stores/authStore.ts'), write: false },
});
const entry = output.find((chunk) => chunk.type === 'chunk' && chunk.isEntry);
const bundlePath = path.join(buildDir, entry.fileName);
await writeFile(bundlePath, entry.code);
const { useAuthStore } = await import(pathToFileURL(bundlePath));
const state = () => useAuthStore.getState();
const credentials = { userId: 'operator@example.test', password: 'Temporary1!' };
const replacement = { ...credentials, newPassword: 'Replacement2!' };
const rejected = (ErrorCode, ErrorDescription) => ({ status: 403, data: { ErrorCode, ErrorDescription } });

beforeEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  localStorage.clear();
  sessionStorage.clear();
});

test('forced password change stays open on policy rejection and can proceed to MFA', async () => {
  respond = (url, body) => {
    assert.equal(url, 'oauth2');
    assert.deepEqual(body, credentials);
    return rejected(1, 'Password change required');
  };
  assert.equal(await state().login(credentials, false), false);
  assert.equal(state().loginRequirement, 'password-change');
  assert.equal(state().isAuthenticated, false);

  respond = () => ({
    status: 403,
    data: { ErrorCode: 3, ErrorDetails: 'POST', ErrorDescription: '3: Password already used.' },
  });
  assert.equal(await state().login(replacement, false), false);
  assert.equal(state().error, 'Password already used.');
  assert.equal(state().loginRequirement, 'password-change');

  respond = () => ({
    status: 403,
    data: { ErrorCode: 5, ErrorDetails: 'Password policy rejected the replacement.', ErrorDescription: '5: Password is invalid' },
  });
  assert.equal(await state().login(replacement, false), false);
  assert.equal(state().error, 'Password policy rejected the replacement.');
  assert.equal(state().loginRequirement, 'password-change');

  respond = (url, body) => {
    assert.equal(url, 'oauth2');
    assert.deepEqual(body, replacement);
    return { data: { uuid: 'challenge', method: 'authenticator' } };
  };
  assert.equal(await state().login(replacement, false), false);
  assert.equal(state().loginRequirement, null);
  assert.equal(state().mfaChallenge.uuid, 'challenge');
  assert.equal(sessionStorage.getItem('access_token'), null);

  respond = (url, body) => {
    if (url === 'oauth2?completeMFAChallenge=true') {
      assert.deepEqual(body, { uuid: 'challenge', answer: '123456' });
      return { data: { access_token: 'test-token' } };
    }
    return { data: { id: 'operator' } };
  };
  assert.equal(await state().submitMfa('123456', false), true);
  assert.equal(state().isAuthenticated, true);
  assert.equal(sessionStorage.getItem('access_token'), 'test-token');
  assert.equal(localStorage.getItem('access_token'), null);
});

test('ordinary login keeps its existing error formatting for method-only details', async () => {
  respond = () => ({
    status: 403,
    data: { ErrorCode: 2, ErrorDetails: 'POST', ErrorDescription: '2: Invalid credentials.' },
  });
  assert.equal(await state().login(credentials), false);
  assert.equal(state().error, 'Access denied');
  assert.equal(state().loginRequirement, null);
});

test('pending email verification is distinct from an invalid password', async () => {
  respond = () => rejected(4, 'Username pending verification.');
  assert.equal(await state().login(credentials), false);
  assert.equal(state().loginRequirement, 'email-verification');

  respond = () => rejected(5, 'Account not yet email validated.');
  assert.equal(await state().login(credentials), false);
  assert.equal(state().loginRequirement, 'email-verification');

  respond = () => rejected(5, 'Password is invalid');
  assert.equal(await state().login(credentials), false);
  assert.equal(state().error, 'Password is invalid');
  assert.equal(state().loginRequirement, null);
});

test('MFA completion can require a password change and can recover through a new login', async () => {
  respond = () => ({ data: { uuid: 'challenge', method: 'authenticator' } });
  assert.equal(await state().login(credentials), false);
  respond = () => rejected(1, 'Password change required');
  assert.equal(await state().submitMfa('123456'), false);
  assert.equal(state().loginRequirement, 'password-change');
  assert.equal(state().mfaChallenge, null);

  respond = (url) => url === 'oauth2'
    ? { data: { access_token: 'test-token' } }
    : { data: { id: 'operator' } };
  assert.equal(await state().login(replacement), true);
  assert.equal(state().loginRequirement, null);
  assert.equal(localStorage.getItem('access_token'), 'test-token');
});
