import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('ChatGPT PKCE 登录、模型强度、流式完成、串行续期及撤销', async context => {
  const dir = await mkdtemp(join(tmpdir(), 'wujie-chatgpt-test-'));
  process.env.WUJIE_DATA_DIR = dir;
  context.after(() => rm(dir, { recursive: true, force: true }));
  const { readChatGPTSession, writeChatGPTSession } = await import('../src/store.js');
  const chatgpt = await import('../src/chatgpt.js');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clientId = 'issued-client_example';
  const scope = 'openid offline_access resource.invoke chatgpt.tokens.use.direct';
  let authorize;
  let renewals = 0;
  let revoked = false;
  let responseBody;
  let completed = true;
  let streamBody;
  let nonceMatches = true;
  let grantScope = scope;
  let responseFailure;
  let rejectAccess = false;
  let finalOnly = false;
  let replyCount = 0;
  const responses = [];
  let temporaryConnectFailure = false;

  const token = () => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode({
      iss: 'https://auth.openai.com', aud: clientId, sub: 'example-user',
      exp: Math.floor(Date.now() / 1000) + 3600,
      nonce: nonceMatches ? authorize.searchParams.get('nonce') : 'wrong',
      email: 'sample@example.test',
    });
    return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  };

  context.mock.method(globalThis, 'fetch', async (url, options) => {
    switch (url) {
      case 'https://auth.openai.com/api/accounts/oauth/token': {
        const data = options.body;
        assert.equal(data.get('resource'), 'https://api.openai.com/v1');
        assert.equal(data.get('client_id'), clientId);
        if (data.get('grant_type') === 'refresh_token') {
          assert.equal(data.get('refresh_token'), renewals ? 'refresh-renewed' : 'refresh-first');
          renewals++;
          return Response.json({ access_token: renewals === 1 ? 'access-renewed' : 'access-final', refresh_token: 'refresh-renewed', expires_in: 3600 });
        }
        assert.equal(data.get('code'), 'example-code');
        assert.equal(data.get('redirect_uri'), 'http://127.0.0.1:8787/auth/callback');
        assert.equal(createHash('sha256').update(data.get('code_verifier')).digest('base64url'), authorize.searchParams.get('code_challenge'));
        return Response.json({ access_token: 'access-first', refresh_token: 'refresh-first', expires_in: 3600, scope: grantScope, id_token: token() });
      }
      case 'https://auth.openai.com/.well-known/jwks.json':
        return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
      case 'https://api.openai.com/v1/models':
        return Response.json({ models: [
          { slug: 'gpt-visible', display_name: 'GPT Visible', visibility: 'list', context_window: 128000, max_input_tokens: 100000, supported_reasoning_levels: [{ effort: 'high' }, { effort: 'ultra' }] },
          { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
        ] });
      case 'https://api.openai.com/v1/responses':
        replyCount++;
        if (responses.length) return responses.shift();
        if (temporaryConnectFailure) {
          temporaryConnectFailure = false;
          throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
        }
        if (rejectAccess && options.headers.Authorization === 'Bearer access-renewed') {
          return Response.json({error: {code: 'invalid_token'}}, {status: 401});
        }
        assert.equal(options.headers.Authorization, renewals === 1 ? 'Bearer access-renewed' : 'Bearer access-final');
        responseBody = JSON.parse(options.body);
        if (responseFailure) return Response.json({ error: responseFailure }, { status: 400 });
        if (streamBody) return new Response(streamBody);
        if (finalOnly) return new Response('data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"完整要点"}]}]}}');
        return new Response('data: {"type":"response.output_text.delta","delta":"讲解"}\n\n' +
          (completed ? 'data: {"type":"response.completed"}\n\n' : ''));
      case 'https://auth.openai.com/api/accounts/oauth/revoke':
        assert.equal(options.body.get('token'), 'refresh-renewed');
        revoked = true;
        return new Response('');
      default:
        assert.fail(`Unexpected upstream request: ${url}`);
    }
  });
  const login = async options => {
    const { id } = await chatgpt.startChatGPTLogin(8787, options);
    authorize = new URL(await chatgpt.loginUrl(id));
    return { id, query: { state: authorize.searchParams.get('state'), client_id: clientId, code: 'example-code' } };
  };
  let attempt = await login();
  const hostId = authorize.searchParams.get('ext_agent_host_id');
  assert.equal(authorize.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  await assert.rejects(chatgpt.finishChatGPTLogin({ ...attempt.query, state: 'wrong' }), { status: 400 });
  nonceMatches = false;
  await assert.rejects(chatgpt.finishChatGPTLogin(attempt.query), /无法验证/);
  assert.equal((await chatgpt.chatgptStatus()).connected, false);
  nonceMatches = true;
  grantScope = 'openid';
  attempt = await login();
  await assert.rejects(chatgpt.finishChatGPTLogin(attempt.query), { status: 403 });
  assert.equal((await chatgpt.chatgptStatus()).needsConsent, true);
  grantScope = scope;
  attempt = await login({ consent: true });
  assert.equal(authorize.searchParams.get('prompt'), 'consent');
  assert.equal(authorize.searchParams.get('client_id'), clientId);
  await chatgpt.finishChatGPTLogin(attempt.query);
  assert.equal((await chatgpt.loginStatus(attempt.id)).status, 'connected');
  await chatgpt.finishChatGPTLogin(attempt.query);
  assert.equal((await chatgpt.chatgptStatus()).account, 'sample@example.test');
  assert.ok(!(await readFile(join(dir, 'chatgpt.session'), 'utf8')).includes('refresh-first'));
  await writeChatGPTSession({ ...await readChatGPTSession(), expiresAt: 0 });
  const [models] = await Promise.all([chatgpt.chatgptModels(), chatgpt.chatgptModels()]);
  assert.equal(renewals, 1);
  assert.deepEqual(models, [{ id: 'gpt-visible', name: 'GPT Visible', efforts: ['high'], contextWindow: 128000, maxInputTokens: 100000 }]);
  await assert.rejects(chatgpt.validateChatGPTModel('gpt-visible', 'low'), { status: 400 });
  await assert.rejects(chatgpt.validateChatGPTModel('gpt-visible', 'ultra'), { status: 400 });
  const config = {
    chatgptModel: 'gpt-visible', chatgptEffort: 'high', temperature: 0, maxTokens: 20,
    messages: [{ role: 'system', content: '指令' }, { role: 'user', content: '问题' }],
  };
  const generate = async (options = {}) => {
    let text = '';
    for await (const chunk of chatgpt.chatgptStream({ ...config, ...options })) text += chunk;
    return text;
  };
  assert.equal(await generate(), '讲解');
  assert.deepEqual(responseBody, {
    model: 'gpt-visible', stream: true, store: false, reasoning: { effort: 'high' },
    input: [{ role: 'developer', content: '指令' }, { role: 'user', content: '问题' }],
  });
  const original = config.messages;
  config.messages = selected => {
    assert.deepEqual(selected, models[0]);
    return original;
  };
  assert.equal(await generate(), '讲解');
  config.messages = original;
  // A completed response may repeat the entire text, even after streamed deltas.
  for (const text of ['提炼', '统计🌊', 'x\ny']) {
    const full = { type: 'response.completed', response: { output: [
      { type: 'message', content: [{ type: 'output_text', text }] },
    ] } };
    for (const deltas of [[], [text], [...text]]) {
      const events = [...deltas.map(delta => ({ type: 'response.output_text.delta', delta })), full];
      streamBody = events.map(event => 'data: ' + JSON.stringify(event)).join('\r\n');
      assert.equal(await generate(), text);
    }
  }
  streamBody = undefined;
  responseFailure = { code: 'invalid_value', param: 'reasoning.effort' };
  await assert.rejects(generate(), { status: 400, message: /不支持所选推理强度/ });
  responseFailure = { code: 'context_length_exceeded' };
  await assert.rejects(generate(), /上下文窗口/);
  responseFailure = undefined;
  // 真实响应流先发 error（详情在 error 下），再发 response.failed。
  for (const [event, status, message] of [
    [{ type: 'error', error: { type: 'invalid_request_error', code: 'subscription_sharing_usage_limit_exceeded' } },
      429, /已达到 ChatGPT 订阅或应用额度上限/],
    [{ type: 'error', error: { type: 'invalid_request_error', code: 'subscription_sharing_user_not_eligible' } },
      403, /无法使用该订阅功能/],
    [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } },
      429, /已达到 ChatGPT 订阅或应用额度上限/],
  ]) {
    streamBody = 'data: ' + JSON.stringify(event) + '\n\n';
    await assert.rejects(generate(), { status, message });
  }
  streamBody = undefined;
  await context.test('提炼只重试一次明确的短时 503 拒绝，普通回答和单次任务不重放', async () => {
    const busy = () => Response.json({ error: { code: 'server_error' } }, { status: 503 });
    responses.push(busy());
    let n = replyCount;
    assert.equal(await generate({ retryBusy: true }), '讲解');
    assert.equal(replyCount - n, 2);
    for (const opts of [{}, { singleAttempt: true, retryBusy: true }, { retryBusy: true }]) {
      const attempts = opts.retryBusy && !opts.singleAttempt ? 2 : 1;
      for (let i = 0; i < attempts; i++) responses.push(busy());
      n = replyCount;
      await assert.rejects(generate(opts), { status: 503, message: /HTTP 503/ });
      assert.equal(replyCount - n, attempts);
    }
  });
  await context.test('区分额度、限速、长等待、超时和流中故障，避免重复请求或泄露上游原文', async () => {
    const stream = event => new Response('data: ' + JSON.stringify(event) + '\n\n');
    for (const [response, status, message] of [
      [Response.json({code:'rate_limit_exceeded'}, { status:429, headers:{'Retry-After':'12'} }), 429, /请求过于频繁.*12 秒/],
      [Response.json({}, { status:429 }), 429, /请求受限/],
      [Response.json({}, { status:503, headers:{'Retry-After':'60'} }), 503, /60 秒/],
      [Response.json({error:{error:{code:'subscription_sharing_usage_unavailable'}}}, {status:503}), 503, /查询 ChatGPT 订阅额度/],
      [Response.json({}, {status:504}), 504, /响应超时/],
      [stream({type:'error',status_code:429,error:{message:'secret'}}), 429, /请求受限/],
      [stream({type:'response.failed',response:{status:'failed',error:{status:403}}}), 403, /账号或工作区/],
      [stream({type:'error',error:{message:'secret',code:'secret'}}), 502, /未提供可识别/],
      [new Response('data: {"type":"response.output_text.delta","delta":"部分"}\n\ndata: {"type":"error","code":"server_error"}\n\n'), 503, /暂时不可用/],
    ]) {
      const n = replyCount;
      responses.push(response);
      await assert.rejects(generate({ retryBusy:true }), err => {
        assert.equal(err.status, status);
        assert.match(err.message, message);
        assert.doesNotMatch(err.message, /secret/);
        return true;
      });
      assert.equal(replyCount - n, 1);
    }
  });
  await context.test('提炼等待重试期间取消，立即停止且不再请求', async () => {
    const controller = new AbortController();
    const n = replyCount;
    responses.push({
      ok: false, status: 503, headers: new Headers(),
      async json() {
        setImmediate(() => controller.abort());
        return { error: { code: 'server_error' } };
      },
    });
    await assert.rejects(generate({ retryBusy: true, signal: controller.signal }), { name: 'AbortError' });
    assert.equal(replyCount - n, 1);
  });
  completed = false;
  await assert.rejects(generate(), /流式回答提前断开/);
  rejectAccess = true;
  finalOnly = true;
  temporaryConnectFailure = true;
  assert.equal(await generate(), '完整要点');
  assert.equal(renewals, 2);
  assert.equal((await chatgpt.chatgptStatus()).connected, true);
  assert.deepEqual(await chatgpt.disconnectChatGPT(), { revoked: true });
  assert.equal(revoked, true);
  assert.equal((await chatgpt.chatgptStatus()).connected, false);
  await login();
  assert.equal(authorize.searchParams.get('client_id'), clientId);
  assert.equal(authorize.searchParams.get('ext_agent_host_id'), hostId);
});
