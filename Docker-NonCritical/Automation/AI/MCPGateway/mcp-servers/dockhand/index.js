import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DOCKHAND_URL = () => (process.env.DOCKHAND_URL || '').replace(/\/$/, '');
const DOCKHAND_USERNAME = () => process.env.DOCKHAND_USERNAME;
const DOCKHAND_PASSWORD = () => process.env.DOCKHAND_PASSWORD;
const REQUEST_TIMEOUT_MS = () => Number(process.env.DOCKHAND_REQUEST_TIMEOUT_MS || 8000);
const ENV_CACHE_TTL_MS = () => Number(process.env.DOCKHAND_ENV_CACHE_TTL_MS || 10000);

let sessionCookie = null;
let environmentsCache = { value: null, expiresAt: 0 };
let requestImplementation = null;

function assertRuntimeConfig() {
  if (!DOCKHAND_URL() || !DOCKHAND_USERNAME() || !DOCKHAND_PASSWORD()) {
    throw new Error('Missing required env vars: DOCKHAND_URL, DOCKHAND_USERNAME, DOCKHAND_PASSWORD');
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS()) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const SENSITIVE_KEY_RE = /(?:password|token|secret|credential|authorization|cookie|header|config|envvar|api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?key|url|host)/i;
const SENSITIVE_TEXT_RE = /(?:["']?)(?:password|token|secret|credential|authorization|cookie|set-cookie|api[_-]?key|private[_-]?key|client[_-]?secret|access[_-]?key)(?:["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,;\s}]+)/gi;

function isSensitiveKey(key) {
  const normalized = String(key).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const isEnvironmentField = normalized === 'env' || normalized === 'envvars' || normalized.includes('environmentvariables');
  return normalized !== 'secretproviderid' && (isEnvironmentField || SENSITIVE_KEY_RE.test(normalized));
}

function sanitizeText(value) {
  let text = String(value);
  text = text.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]');
  text = text.replace(SENSITIVE_TEXT_RE, '[REDACTED]');
  text = text.replace(/https?:\/\/[^\s"']+/gi, '[URL REDACTED]');
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function sanitizeBoundary(value, seen = new WeakSet()) {
  if (typeof value === 'string') return sanitizeText(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return undefined;
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeBoundary(item, seen));
  const safe = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) continue;
    const sanitized = sanitizeBoundary(item, seen);
    if (sanitized === undefined) continue;
    if (sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized) && Object.keys(sanitized).length === 0) continue;
    safe[key] = sanitized;
  }
  return safe;
}

function sanitizedErrorDetail(value) {
  if (typeof value === 'string' && /(?:^|\n)\s*(?:event|data):/i.test(value)) return '';
  if (value && typeof value === 'object') {
    const safe = sanitizeBoundary(value);
    const detail = safe && typeof safe === 'object'
      ? ['message', 'error', 'detail', 'title', 'code'].find((key) => safe[key] !== undefined)
      : undefined;
    return detail ? sanitizedErrorDetail(safe[detail]) : '';
  }
  return sanitizeText(value || '');
}

function dockhandError(status, payload) {
  const detail = sanitizedErrorDetail(payload);
  return new Error(`Dockhand request failed (${status})${detail ? `: ${detail}` : ''}`);
}

async function login() {
  assertRuntimeConfig();
  const res = await fetchWithTimeout(`${DOCKHAND_URL()}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: DOCKHAND_USERNAME(), password: DOCKHAND_PASSWORD() }),
  });
  const text = await res.text();
  if (!res.ok) throw dockhandError(res.status, text);
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/dockhand_session=([^;]+)/);
  if (!match) throw new Error('No session cookie in Dockhand login response');
  sessionCookie = match[1];
}

async function request(method, requestPath, body) {
  if (requestImplementation) return requestImplementation(method, requestPath, body);
  assertRuntimeConfig();
  if (!sessionCookie) await login();
  const opts = {
    method,
    headers: {
      Cookie: `dockhand_session=${sessionCookie}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  let res = await fetchWithTimeout(`${DOCKHAND_URL()}${requestPath}`, opts);
  if (res.status === 401) {
    sessionCookie = null;
    await login();
    opts.headers.Cookie = `dockhand_session=${sessionCookie}`;
    res = await fetchWithTimeout(`${DOCKHAND_URL()}${requestPath}`, opts);
  }
  const text = await res.text();
  let payload;
  try { payload = JSON.parse(text); } catch { payload = text; }
  if (!res.ok) throw dockhandError(res.status, payload);
  return payload;
}

export function setRequestImplementationForTests(implementation) {
  requestImplementation = implementation;
}

export function resetStateForTests() {
  requestImplementation = null;
  sessionCookie = null;
  environmentsCache = { value: null, expiresAt: 0 };
}

export { request, sanitizeBoundary, sanitizeText, sanitizedErrorDetail };

// Fetch all environments and return array of {id, name}
async function getEnvironments() {
  if (environmentsCache.value && Date.now() < environmentsCache.expiresAt) {
    return environmentsCache.value;
  }
  const envs = await request('GET', '/api/environments');
  const normalized = Array.isArray(envs) ? envs : [];
  environmentsCache = {
    value: normalized,
    expiresAt: Date.now() + ENV_CACHE_TTL_MS,
  };
  return normalized;
}

// Query a path across all environments and aggregate results, tagging each item with envId/envName
async function queryAllEnvs(pathFn) {
  const envs = await getEnvironments();
  const perEnvResults = await Promise.allSettled(envs.map(async (env) => {
    const data = await request('GET', pathFn(env.id));
    if (!Array.isArray(data)) return [];
    return data.map((item) => ({ ...item, _envId: env.id, _envName: env.name }));
  }));

  const results = [];
  for (const settled of perEnvResults) {
    if (settled.status === 'fulfilled') {
      results.push(...settled.value);
    }
  }
  return results;
}

function envParam(envId) {
  return envId ? `?env=${encodeURIComponent(envId)}` : '';
}

function assertPlainArgs(toolName, args, allowedKeys, requiredKeys = []) {
  if (args === undefined) args = {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${toolName}: arguments must be an object`);
  }
  for (const key of Object.keys(args)) {
    if (!allowedKeys.includes(key)) throw new Error(`${toolName}: undeclared argument '${key}'`);
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(args, key)) throw new Error(`${toolName}: missing required argument '${key}'`);
  }
  return args;
}

function assertNonNegativeInteger(toolName, key, value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${toolName}: ${key} must be a non-negative integer`);
  }
}

function assertString(toolName, key, value, { allowEmpty = true } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    throw new Error(`${toolName}: ${key} must be a${allowEmpty ? ' ' : ' non-empty '}string`);
  }
}

function validateTouchedToolArgs(name, args) {
  if (name === 'list_secret_providers') {
    return assertPlainArgs(name, args, []);
  }
  if (name === 'get_git_stack') {
    const value = assertPlainArgs(name, args, ['stackId'], ['stackId']);
    assertNonNegativeInteger(name, 'stackId', value.stackId);
    return value;
  }
  if (name === 'create_git_stack') {
    const value = assertPlainArgs(name, args, [
      'stackName', 'repositoryId', 'environmentId', 'composePath', 'contextDir',
      'envFilePath', 'deployNow', 'secretProviderId',
    ], ['stackName', 'repositoryId', 'environmentId', 'composePath']);
    assertString(name, 'stackName', value.stackName, { allowEmpty: false });
    assertNonNegativeInteger(name, 'repositoryId', value.repositoryId);
    assertNonNegativeInteger(name, 'environmentId', value.environmentId);
    assertString(name, 'composePath', value.composePath, { allowEmpty: false });
    if (Object.hasOwn(value, 'contextDir')) assertString(name, 'contextDir', value.contextDir);
    if (Object.hasOwn(value, 'envFilePath')) assertString(name, 'envFilePath', value.envFilePath);
    if (Object.hasOwn(value, 'deployNow') && typeof value.deployNow !== 'boolean') {
      throw new Error(`${name}: deployNow must be a boolean`);
    }
    if (Object.hasOwn(value, 'secretProviderId')) {
      assertNonNegativeInteger(name, 'secretProviderId', value.secretProviderId);
    }
    return value;
  }
  if (name === 'update_git_stack') {
    const value = assertPlainArgs(name, args, ['stackId', 'envVars', 'deployNow', 'secretProviderId'], ['stackId', 'envVars']);
    assertNonNegativeInteger(name, 'stackId', value.stackId);
    if (!Array.isArray(value.envVars) || value.envVars.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error(`${name}: envVars must be an array of objects`);
    }
    if (Object.hasOwn(value, 'deployNow') && typeof value.deployNow !== 'boolean') {
      throw new Error(`${name}: deployNow must be a boolean`);
    }
    if (Object.hasOwn(value, 'secretProviderId') && value.secretProviderId !== null) {
      assertNonNegativeInteger(name, 'secretProviderId', value.secretProviderId);
    }
    return value;
  }
  return args;
}

const PROVIDER_SUMMARY_KEYS = ['id', 'name', 'type', 'createdAt', 'updatedAt', 'created', 'updated', 'status', 'enabled'];
const GIT_STACK_LIFECYCLE_KEYS = [
  'id', 'stackId', 'stackName', 'name', 'status', 'state', 'lifecycleStatus',
  'deploymentStatus', 'environmentId', 'repositoryId', 'composePath', 'contextDir',
  'autoUpdate', 'deployNow', 'webhookEnabled', 'createdAt', 'updatedAt',
  'lastDeployedAt', 'lastDeploymentAt', 'lastSyncAt', 'secretProviderId',
];

function safeScalar(value) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  return typeof value === 'string' ? sanitizeText(value) : undefined;
}

function sanitizeProviderSummaries(data) {
  if (!Array.isArray(data)) throw new Error('Dockhand returned malformed secret provider data');
  return data.flatMap((provider) => {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) return [];
    const summary = {};
    for (const key of PROVIDER_SUMMARY_KEYS) {
      if (!Object.hasOwn(provider, key)) continue;
      const value = safeScalar(provider[key]);
      if (value !== undefined) summary[key] = value;
    }
    if (!Number.isSafeInteger(summary.id) || summary.id < 0) return [];
    return [summary];
  });
}

function sanitizeGitStack(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Dockhand returned malformed Git stack data');
  }
  const safe = {};
  for (const key of GIT_STACK_LIFECYCLE_KEYS) {
    if (!Object.hasOwn(data, key)) continue;
    if (key === 'secretProviderId') {
      if (data[key] === null || (Number.isSafeInteger(data[key]) && data[key] >= 0)) safe[key] = data[key];
      continue;
    }
    const value = safeScalar(data[key]);
    if (value !== undefined) safe[key] = value;
  }
  return safe;
}

function sanitizeToolResult(name, data) {
  if (name === 'list_secret_providers') return sanitizeProviderSummaries(data);
  if (name === 'get_git_stack') return sanitizeGitStack(data);
  return sanitizeBoundary(data);
}

const TOOLS = [
  {
    name: 'list_environments',
    description: 'List all Docker environments (hosts) managed by Dockhand, including their IDs, names, and connection status',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_containers',
    description: 'List Docker containers. Provide envId to query a specific environment; omit to aggregate across all environments.',
    inputSchema: {
      type: 'object',
      properties: {
        envId: { type: 'number', description: 'Environment ID from list_environments. Omit to query all environments.' },
      },
    },
  },
  {
    name: 'get_container',
    description: 'Get details for a specific container by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Container ID' },
        envId: { type: 'number', description: 'Environment ID (recommended for accuracy)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_container_logs',
    description: 'Get logs from a container',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Container ID' },
        envId: { type: 'number', description: 'Environment ID' },
        tail: { type: 'number', description: 'Number of log lines to return (default 100)' },
      },
      required: ['id'],
    },
  },
  {
    name: 'restart_container',
    description: 'Restart a Docker container by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'start_container',
    description: 'Start a stopped Docker container by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'stop_container',
    description: 'Stop a running Docker container by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['id'],
    },
  },
  {
    name: 'list_stacks',
    description: 'List Docker Compose stacks. Provide envId to query a specific environment; omit to aggregate across all environments.',
    inputSchema: {
      type: 'object',
      properties: {
        envId: { type: 'number', description: 'Environment ID from list_environments. Omit to query all environments.' },
      },
    },
  },
  {
    name: 'get_stack',
    description: 'Get details of a specific stack by name',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Stack name as shown in Dockhand' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_stack_compose',
    description: 'Get the compose file content for a stack',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_git_repositories',
    description: 'List Dockhand Git repositories',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_secret_providers',
    description: 'List safe summaries of Dockhand secret providers without provider configuration or credentials',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_git_stacks',
    description: 'List Dockhand Git-managed stacks',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_git_stack',
    description: 'Create a Dockhand Git-managed Compose stack from a repository. Does not deploy unless deployNow is true.',
    inputSchema: {
      type: 'object',
      properties: {
        stackName: { type: 'string' },
        repositoryId: { type: 'number' },
        environmentId: { type: 'number' },
        composePath: { type: 'string' },
        contextDir: { type: 'string' },
        envFilePath: { type: 'string' },
        deployNow: { type: 'boolean' },
        secretProviderId: { type: 'number', description: 'Optional Dockhand secret-provider ID' },
      },
      required: ['stackName', 'repositoryId', 'environmentId', 'composePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'deploy_git_stack',
    description: 'Deploy a Dockhand Git-managed stack by ID',
    inputSchema: {
      type: 'object',
      properties: { stackId: { type: 'number' } },
      required: ['stackId'],
    },
  },
  {
    name: 'get_git_stack',
    description: 'Get safe lifecycle metadata for a Dockhand Git-managed stack by ID',
    inputSchema: {
      type: 'object',
      properties: { stackId: { type: 'number' } },
      required: ['stackId'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_git_stack',
    description: 'Update Dockhand Git stack variables and optionally deploy',
    inputSchema: {
      type: 'object',
      properties: {
        stackId: { type: 'number' },
        envVars: { type: 'array', items: { type: 'object' } },
        deployNow: { type: 'boolean' },
        secretProviderId: { type: ['number', 'null'], description: 'Optional provider ID; null explicitly unbinds the provider' },
      },
      required: ['stackId', 'envVars'],
      additionalProperties: false,
    },
  },
  {
    name: 'restart_stack',
    description: 'Restart all containers in a Dockhand stack',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'start_stack',
    description: 'Start a stopped Dockhand stack',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'stop_stack',
    description: 'Stop a running Dockhand stack (docker compose down)',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        envId: { type: 'number', description: 'Environment ID' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_pending_updates',
    description: 'List containers that have available image updates. Provide envId for a specific environment or omit to check all.',
    inputSchema: {
      type: 'object',
      properties: {
        envId: { type: 'number', description: 'Environment ID. Omit to check all environments.' },
      },
    },
  },
];

export async function callTool(name, args) {
  args = validateTouchedToolArgs(name, args);
  let data;
  switch (name) {
    case 'list_environments':
      data = await request('GET', '/api/environments');
      break;

    case 'list_containers':
      if (args?.envId) data = await request('GET', `/api/containers?env=${args.envId}`);
      else data = await queryAllEnvs((id) => `/api/containers?env=${id}`);
      break;

    case 'get_container':
      data = await request('GET', `/api/containers/${encodeURIComponent(args.id)}${envParam(args?.envId)}`);
      break;

    case 'get_container_logs':
      data = await request('GET', `/api/containers/${encodeURIComponent(args.id)}/logs?tail=${args.tail ?? 100}${args?.envId ? `&env=${args.envId}` : ''}`);
      break;

    case 'restart_container':
      data = await request('POST', `/api/containers/${encodeURIComponent(args.id)}/restart${envParam(args?.envId)}`);
      break;

    case 'start_container':
      data = await request('POST', `/api/containers/${encodeURIComponent(args.id)}/start${envParam(args?.envId)}`);
      break;

    case 'stop_container':
      data = await request('POST', `/api/containers/${encodeURIComponent(args.id)}/stop${envParam(args?.envId)}`);
      break;

    case 'list_stacks':
      if (args?.envId) data = await request('GET', `/api/stacks?env=${args.envId}`);
      else data = await queryAllEnvs((id) => `/api/stacks?env=${id}`);
      break;

    case 'get_stack':
      data = await request('GET', `/api/stacks/${encodeURIComponent(args.name)}${envParam(args?.envId)}`);
      break;

    case 'get_stack_compose':
      data = await request('GET', `/api/stacks/${encodeURIComponent(args.name)}/compose${envParam(args?.envId)}`);
      break;

    case 'list_git_repositories':
      data = await request('GET', '/api/git/repositories');
      break;

    case 'list_secret_providers':
      data = await request('GET', '/api/secret-providers');
      break;

    case 'list_git_stacks':
      data = await request('GET', '/api/git/stacks');
      break;

    case 'create_git_stack': {
      const payload = {
        stackName: args.stackName,
        repositoryId: args.repositoryId,
        environmentId: args.environmentId,
        composePath: args.composePath,
        contextDir: args.contextDir ?? '.',
        envFilePath: args.envFilePath ?? '',
        autoUpdate: false,
        deployNow: args.deployNow ?? false,
      };
      if (Object.hasOwn(args, 'secretProviderId')) payload.secretProviderId = args.secretProviderId;
      data = await request('POST', '/api/git/stacks', payload);
      break;
    }

    case 'deploy_git_stack':
      if (Array.isArray(args?.envVars)) data = await request('PUT', '/api/git/stacks/' + encodeURIComponent(args.stackId), { envVars: args.envVars, deployNow: args.deployNow ?? false });
      else data = await request('POST', '/api/git/stacks/' + encodeURIComponent(args.stackId) + '/deploy');
      break;

    case 'get_git_stack':
      data = await request('GET', '/api/git/stacks/' + encodeURIComponent(args.stackId));
      break;

    case 'update_git_stack': {
      const payload = { envVars: args.envVars, deployNow: args.deployNow ?? false };
      if (Object.hasOwn(args, 'secretProviderId')) payload.secretProviderId = args.secretProviderId;
      data = await request('PUT', '/api/git/stacks/' + encodeURIComponent(args.stackId), payload);
      break;
    }

    case 'restart_stack':
      data = await request('POST', `/api/stacks/${encodeURIComponent(args.name)}/restart${envParam(args?.envId)}`);
      break;

    case 'start_stack':
      data = await request('POST', `/api/stacks/${encodeURIComponent(args.name)}/start${envParam(args?.envId)}`);
      break;

    case 'stop_stack':
      data = await request('POST', `/api/stacks/${encodeURIComponent(args.name)}/down${envParam(args?.envId)}`);
      break;

    case 'get_pending_updates':
      if (args?.envId) data = await request('GET', `/api/containers/pending-updates?env=${args.envId}`);
      else data = await queryAllEnvs((id) => `/api/containers/pending-updates?env=${id}`);
      break;

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
  return sanitizeToolResult(name, data);
}

export { TOOLS };

export async function startServer() {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js');
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const { CallToolRequestSchema, ListToolsRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const server = new Server(
    { name: 'dockhand-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    try {
      const data = await callTool(name, args);
      return {
        content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: `Error: ${sanitizeText(message)}` }],
        isError: true,
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertRuntimeConfig();
    await startServer();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(sanitizeText(message));
    process.exit(1);
  }
}
