import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  callTool,
  request,
  resetStateForTests,
  sanitizeBoundary,
  sanitizedErrorDetail,
  setRequestImplementationForTests,
  TOOLS,
} from '../index.js';

afterEach(() => resetStateForTests());

test('list_secret_providers returns only safe provider summaries', async () => {
  setRequestImplementationForTests(async () => ([{
    id: 7,
    name: 'Estate Vault',
    type: 'vaultwarden',
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    token: 'synthetic-token',
    host: 'https://private.example',
    config: { apiKey: 'synthetic-key' },
    nested: { env: { PASSWORD: 'synthetic-password' } },
    arbitrary: 'must not cross boundary',
  }]));

  const result = await callTool('list_secret_providers', {});
  assert.deepEqual(result, [{
    id: 7,
    name: 'Estate Vault',
    type: 'vaultwarden',
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
  }]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-(token|key|password)|private\.example|arbitrary/);
});

test('recursive boundary sanitizer removes nested sensitive fields', () => {
  const result = sanitizeBoundary({
    safe: 'ok',
    nested: {
      keep: 1,
      token: 'synthetic-token',
      deeper: {
        authorization: 'Bearer synthetic-token',
        config: { url: 'https://private.example', value: 'synthetic-value' },
      },
    },
    secretProviderId: 11,
  });

  assert.deepEqual(result, { safe: 'ok', nested: { keep: 1 }, secretProviderId: 11 });
  assert.doesNotMatch(JSON.stringify(result), /synthetic|private\.example/);
});

test('create_git_stack preserves the existing request and binds only an explicit numeric provider', async () => {
  const calls = [];
  setRequestImplementationForTests(async (...call) => {
    calls.push(call);
    return { id: 22, status: 'created', token: 'synthetic-token' };
  });

  await callTool('create_git_stack', {
    stackName: 'docsight',
    repositoryId: 3,
    environmentId: 2,
    composePath: 'Docker-NonCritical/Tools/DocSight/docsight.yml',
    secretProviderId: 11,
  });
  await callTool('create_git_stack', {
    stackName: 'docsight-no-provider',
    repositoryId: 3,
    environmentId: 2,
    composePath: 'compose.yml',
  });

  assert.deepEqual(calls[0], ['POST', '/api/git/stacks', {
    stackName: 'docsight',
    repositoryId: 3,
    environmentId: 2,
    composePath: 'Docker-NonCritical/Tools/DocSight/docsight.yml',
    contextDir: '.',
    envFilePath: '',
    autoUpdate: false,
    deployNow: false,
    secretProviderId: 11,
  }]);
  assert.equal(Object.hasOwn(calls[1][2], 'secretProviderId'), false);
});

test('update_git_stack preserves full replacement envVars/deployNow and null unbind semantics', async () => {
  const calls = [];
  setRequestImplementationForTests(async (...call) => {
    calls.push(call);
    return { id: 22, status: 'updated' };
  });

  await callTool('update_git_stack', { stackId: 22, envVars: [{ key: 'MODE', value: 'safe' }], deployNow: true, secretProviderId: 11 });
  await callTool('update_git_stack', { stackId: 22, envVars: [], deployNow: false, secretProviderId: null });
  await callTool('update_git_stack', { stackId: 22, envVars: [] });

  assert.deepEqual(calls.map((call) => call.slice(0, 2)), [
    ['PUT', '/api/git/stacks/22'],
    ['PUT', '/api/git/stacks/22'],
    ['PUT', '/api/git/stacks/22'],
  ]);
  assert.deepEqual(calls[0][2], { envVars: [{ key: 'MODE', value: 'safe' }], deployNow: true, secretProviderId: 11 });
  assert.deepEqual(calls[1][2], { envVars: [], deployNow: false, secretProviderId: null });
  assert.deepEqual(calls[2][2], { envVars: [], deployNow: false });
});

test('secretProviderId rejects malformed create/update input', async () => {
  const validCreate = { stackName: 'x', repositoryId: 1, environmentId: 2, composePath: 'compose.yml' };
  await assert.rejects(() => callTool('create_git_stack', { ...validCreate, secretProviderId: null }), /secretProviderId must be a non-negative integer/);
  await assert.rejects(() => callTool('create_git_stack', { ...validCreate, secretProviderId: '11' }), /secretProviderId must be a non-negative integer/);
  await assert.rejects(() => callTool('update_git_stack', { stackId: 1, envVars: [], secretProviderId: '11' }), /secretProviderId must be a non-negative integer/);
  await assert.rejects(() => callTool('update_git_stack', { stackId: 1, envVars: [], undeclared: true }), /undeclared argument/);
});

test('get_git_stack returns safe lifecycle metadata and provider id only', async () => {
  setRequestImplementationForTests(async () => ({
    id: 22,
    name: 'docsight',
    status: 'running',
    environmentId: 2,
    secretProviderId: 11,
    createdAt: '2026-01-01T00:00:00Z',
    envVars: [{ key: 'MQTT_PASSWORD', value: 'synthetic-password' }],
    config: { token: 'synthetic-token' },
    composeUrl: 'https://private.example/compose.yml',
    arbitrary: 'must not cross boundary',
  }));

  const result = await callTool('get_git_stack', { stackId: 22 });
  assert.deepEqual(result, {
    id: 22,
    name: 'docsight',
    status: 'running',
    environmentId: 2,
    secretProviderId: 11,
    createdAt: '2026-01-01T00:00:00Z',
  });
  assert.doesNotMatch(JSON.stringify(result), /synthetic|private\.example|envVars|config|composeUrl/);
});

test('non-2xx and SSE error text is sanitized before it reaches the caller', async () => {
  const previousFetch = globalThis.fetch;
  const previousEnv = {
    DOCKHAND_URL: process.env.DOCKHAND_URL,
    DOCKHAND_USERNAME: process.env.DOCKHAND_USERNAME,
    DOCKHAND_PASSWORD: process.env.DOCKHAND_PASSWORD,
  };
  process.env.DOCKHAND_URL = 'http://synthetic-dockhand.invalid';
  process.env.DOCKHAND_USERNAME = 'synthetic-user';
  process.env.DOCKHAND_PASSWORD = 'synthetic-password';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/auth/login')) {
      return new Response('{}', { status: 200, headers: { 'set-cookie': 'dockhand_session=synthetic-session' } });
    }
    return new Response('event: error\ndata: {"token":"synthetic-token","message":"upstream failure"}', { status: 502 });
  };

  try {
    await assert.rejects(
      () => request('GET', '/api/secret-providers'),
      (error) => {
        assert.match(error.message, /Dockhand request failed \(502\)/);
        assert.doesNotMatch(error.message, /synthetic-token|synthetic-password|event:|data:/);
        return true;
      },
    );
    assert.equal(sanitizedErrorDetail('event: error\ndata: {"token":"synthetic-token"}'), '');
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('MCP schemas declare the new tool and reject extra provider arguments', () => {
  const providerTool = TOOLS.find((tool) => tool.name === 'list_secret_providers');
  const createTool = TOOLS.find((tool) => tool.name === 'create_git_stack');
  const updateTool = TOOLS.find((tool) => tool.name === 'update_git_stack');
  assert.ok(providerTool);
  assert.equal(providerTool.inputSchema.additionalProperties, false);
  assert.ok(createTool.inputSchema.properties.secretProviderId);
  assert.deepEqual(updateTool.inputSchema.properties.secretProviderId.type, ['number', 'null']);
});
