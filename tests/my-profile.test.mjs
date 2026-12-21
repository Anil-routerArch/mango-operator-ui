import assert from 'node:assert/strict';
import test from 'node:test';
import { AxiosError } from 'axios';
import { createSourceLoader } from './load-api-module.mjs';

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
  return { axiosSec, queryClient, session, user, useAuthStore, profile: load('api/profile') };
}

for (const role of ['root', 'csr']) {
  test(`${role} updates only their own profile and refreshes it through OWSEC`, async (t) => {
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
      ['get', 'oauth2?me=true', undefined],
    ]);
    assert.deepEqual(useAuthStore.getState().user, updated);
  });
}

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
  assert.equal(reads, 1);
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
