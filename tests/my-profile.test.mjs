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
  const load = createSourceLoader({
    runtimeEnv: { VITE_UCENTRALSEC_URL: 'https://owsec.example.test' },
    moduleOverrides: { '@tanstack/react-query': { useQuery: (options) => options } },
  });
  const { axiosSec, setApiToken } = load('api/client');
  const { queryClient } = load('api/queryClient');
  const { useAuthStore } = load('stores/authStore');
  const user = { id: 'signed-in', email: 'operator@example.test', userRole: role, name: 'Operator' };
  const session = { user, token: 'test-token', isAuthenticated: true, isInitialized: true };
  useAuthStore.setState(session);
  setApiToken(session.token);
  t.after(() => queryClient.clear());
  return {
    axiosSec, queryClient, session, user, useAuthStore,
    profile: load('api/profile'), keys: load('api/profileApiKeys'),
  };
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

test('profile notes are appended to the signed-in account and refreshed with the server author and date', async (t) => {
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
    ['get', 'oauth2?me=true', undefined],
  ]);
  assert.deepEqual(useAuthStore.getState().user.notes, notes);
});

test('API key listing caches only metadata and requests a credential when the user views or copies it', async (t) => {
  const { axiosSec, queryClient, keys } = setup(t, 'csr');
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
  const options = keys.useProfileApiKeys('signed-in');
  await queryClient.fetchQuery(options);
  assert.deepEqual(queryClient.getQueryData(options.queryKey), [{
    id: entry.id, name: entry.name, description: entry.description, expiresOn: entry.expiresOn, lastUse: 0,
  }]);
  assert.equal(await keys.getOwnApiKeyValue(entry.id), entry.apiKey);
  assert.equal(requests, 2);
  await assert.rejects(queryClient.fetchQuery(keys.useProfileApiKeys('other-user')), /session changed/);
  assert.equal(requests, 2);
});

test('API key create, description update, and revoke match the OWSEC contract', async (t) => {
  const { axiosSec, queryClient, keys } = setup(t, 'admin');
  const calls = [];
  const expiresOn = 1900000000;
  const queryKey = keys.useProfileApiKeys('signed-in').queryKey;
  queryClient.setQueryData(queryKey, []);
  axiosSec.defaults.adapter = async (config) => {
    assert.equal(config.url, 'apiKey/signed-in');
    calls.push([config.method, config.params, config.data && JSON.parse(config.data)]);
    return { config, status: 200, data: { id: 'test-key', name: 'deploy', apiKey: 'fixture-secret' } };
  };
  const created = await keys.createOwnApiKey({ name: 'Deploy', description: '', expiresOn, userUuid: 'other-user' });
  assert.deepEqual(created, { name: 'deploy', value: 'fixture-secret' });
  assert.deepEqual(queryClient.getQueryData(queryKey), []);
  assert.equal(queryClient.getQueryState(queryKey).isInvalidated, true);
  await keys.updateOwnApiKey('test-key', 'New description');
  await keys.revokeOwnApiKey('test-key');
  assert.deepEqual(calls, [
    ['post', undefined, { userUuid: 'signed-in', name: 'Deploy', description: '', expiresOn }],
    ['put', { keyUuid: 'test-key' }, { id: 'test-key', userUuid: 'signed-in', description: 'New description' }],
    ['delete', { keyUuid: 'test-key' }, undefined],
  ]);
});
