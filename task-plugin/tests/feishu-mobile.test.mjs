import test from "node:test";
import assert from "node:assert/strict";
import { feishuMobile, prepareFeishuBrief } from "../../src/hub/task-panel/feishu-mobile.ts";

const signal = new AbortController().signal;
const user = "ou_fixture";
const chatId = "oc_private";
const sender = { id: user, id_type: "open_id", sender_type: "user" };
const body = (content) => ({ content: JSON.stringify(content) });
const item = (fields = {}) => ({
  chat_id: chatId,
  message_id: "om_text",
  msg_type: "text",
  create_time: String(Date.now()),
  sender,
  body: body({ text: "  核对清单  " }),
  ...fields,
});
const audio = () =>
  item({
    message_id: "om_audio",
    msg_type: "audio",
    body: body({ file_key: "file_v3-test", duration: 2000 }),
  });
// Header placeholders only. No recording, media codec or service is used.
const opus = Buffer.from("OggS" + "\0".repeat(24) + "OpusHead");
const mp3 = Buffer.from("ID3-placeholder");
const ok = (data) => Response.json({ code: 0, data });
const p2p = () => ok({ chat_mode: "p2p" });
const sent = () => ok({ message_id: "om_sent" });
const api = "/open-apis/im/v1/";

function fake(...replies) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    return replies.shift()();
  };
  const poll = (items, options = {}) =>
    feishuMobile(items, {
      chatId,
      user,
      sinceMs: Date.now() - 60_000,
      token: "fixture",
      signal,
      transport,
      ...options,
    });
  return { calls, poll, transport };
}

test("a scheduled brief verifies p2p again and requires a matching Feishu message receipt", async () => {
  const ctx = { user, chatId, token: "offline", signal };
  const key = "a".repeat(64);
  const first = fake(p2p, sent);
  const send = await prepareFeishuBrief({ ...ctx, transport: first.transport });
  assert.equal(first.calls.length, 1);
  await assert.rejects(send(" ".repeat(2), key), /invalid_text/);
  await assert.rejects(send("x".repeat(4001), key), /invalid_text/);
  await send("Buy 2 tomatoes", key);
  assert.deepEqual(JSON.parse(first.calls[1].body), {
    receive_id: user, msg_type: "text", content: JSON.stringify({ text: "Buy 2 tomatoes" }), uuid: key.slice(0, 32),
  });
  assert.equal(first.calls[1].url.searchParams.get("receive_id_type"), "open_id");
  assert.equal(first.calls[1].redirect, "error");
  for (const data of [{}, { message_id: "om_1", chat_id: "oc_other" }]) {
    const bad = fake(p2p, () => ok(data));
    const deliver = await prepareFeishuBrief({ ...ctx, transport: bad.transport });
    await assert.rejects(deliver("brief", key), /unconfirmed/);
    assert.equal(bad.calls.length, 2);
  }
  const cancelled = new AbortController();
  const late = fake(p2p, sent);
  const deliver = await prepareFeishuBrief({ ...ctx, transport: late.transport, signal: cancelled.signal });
  cancelled.abort();
  await assert.rejects(deliver("brief", key));
  assert.equal(late.calls.length, 1);
});

test("only fresh, direct text or voice from the bound user and chat can trigger verification", async () => {
  const { calls, poll } = fake();
  const now = Date.now();
  const ignored = [
    null,
    {},
    item({ deleted: true }),
    item({ upper_message_id: "om_forwarded" }),
    item({ sender: { ...sender, id_type: "app_id" } }),
    item({ sender: { ...sender, sender_type: "app" } }),
    item({ sender: { ...sender, id: "ou_other" } }),
    item({ chat_id: "oc_other" }),
    item({ chat_type: "group" }),
    item({ chat_mode: "topic" }),
    item({ msg_type: "post" }),
    item({ create_time: String(now - 61_000) }),
    item({ create_time: now + 90_000 }),
    item({ create_time: "NaN" }),
    item({ message_id: "../path" }),
    item({ body: { content: "{bad" } }),
    item({ body: body({ text: " " }) }),
    item({ body: body({ text: "x".repeat(4001) }) }),
    { ...audio(), body: body({ file_key: "../x?type=image" }) },
    { ...audio(), msg_type: "file" },
  ];
  assert.deepEqual(await poll(ignored), []);
  assert.deepEqual(await poll([item({ create_time: now - 601_000 })], { sinceMs: 0 }), []);
  await assert.rejects(poll([item()], { chatId: "oc_chat/../other" }), /permissions/);
  assert.equal(calls.length, 0);
});

test("chat membership and p2p proof are required even for a matching sender in a private group", async () => {
  for (const chat of [
    {},
    { chat_mode: "group", chat_type: "private" },
    { chat_mode: "topic" },
    { chat_mode: "p2p", chat_id: "oc_different" },
  ]) {
    const { calls, poll } = fake(() => ok(chat));
    await assert.rejects(poll([item(), audio()]), /permissions/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].url.pathname, api + "chats/" + chatId);
  }
});

test("one chat check per eligible page, no eager download, and replies only to the bound open_id", async () => {
  const { calls, poll } = fake(
    p2p,
    sent,
    () =>
      new Response(opus, {
        headers: { "Content-Type": "application/octet-stream" },
      }),
    p2p,
    sent,
  );
  const inbox = item(),
    voice = audio();
  const options = { user, chatId };
  const messages = await poll([inbox, inbox, voice, voice], options);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    messages.map((m) => m.id),
    ["om_text", "om_audio"],
  );
  const [text, sound] = messages;
  assert.equal(text.sentAt, Number(inbox.create_time));
  assert.equal(text.text, "核对清单");
  assert.equal(text.loadAudio, undefined);
  assert.equal(sound.voice, true);
  assert.deepEqual(sound.audioFormats, ["opus", "mp3"]);
  assert.equal(sound.text, undefined);
  options.user = "ou_changed";
  voice.body = body({ file_key: "changed" });
  const answer = '已核对\n"周报"';
  await text.reply(answer, signal);
  const data = await sound.loadAudio(signal);
  assert.equal(data.format, "opus");
  assert.deepEqual(Buffer.from(data.bytes), opus);
  assert.equal(calls[2].url.pathname, api + "messages/om_audio/resources/file_v3-test");
  assert.equal(calls[2].url.search, "?type=file");
  const [replay] = await poll([inbox]);
  await replay.reply(answer, signal);
  const post = JSON.parse(calls[1].body);
  assert.equal(calls[1].url.pathname, api + "messages");
  assert.equal(calls[1].url.search, "?receive_id_type=open_id");
  assert.equal(post.receive_id, user);
  assert.equal(post.msg_type, "text");
  assert.deepEqual(JSON.parse(post.content), { text: answer });
  assert.ok(post.uuid && post.uuid.length <= 50);
  assert.equal(JSON.parse(calls[4].body).uuid, post.uuid);
  for (const call of calls) {
    assert.equal(call.url.origin, "https://open.feishu.cn");
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    assert.equal(call.headers.Authorization, "Bearer fixture");
  }
});

test("voice uploads use OPUS, MP3 is a file attachment, and rejected uploads never send a message", async () => {
  for (const [format, bytes, type, fileType] of [
    ["opus", opus, "audio", "opus"],
    ["mp3", mp3, "file", "stream"],
  ]) {
    const { calls, poll } = fake(p2p, () => ok({ file_key: "file_reply" }), sent);
    const [message] = await poll([item()]);
    await message.replyAudio({ format, bytes }, signal);
    assert.equal(calls[1].url.pathname, api + "files");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].headers["Content-Type"], undefined);
    const form = calls[1].body;
    assert.equal(form.get("file_name"), "reply." + format);
    assert.equal(form.get("file_type"), fileType);
    assert.deepEqual(Buffer.from(await form.get("file").arrayBuffer()), bytes);
    const sentBody = JSON.parse(calls[2].body);
    assert.equal(sentBody.receive_id, user);
    assert.equal(sentBody.msg_type, type);
    assert.deepEqual(JSON.parse(sentBody.content), { file_key: "file_reply" });
  }
  const { poll, calls } = fake(p2p, () => ok({ file_key: "../unexpected" }));
  const [message] = await poll([item()]);
  for (const bad of [
    { format: "opus", bytes: mp3 },
    { format: "wav", bytes: opus },
    { format: "opus", bytes: new Uint8Array(8 * 1024 * 1024 + 1) },
  ])
    await assert.rejects(message.replyAudio(bad, signal), /invalid_audio/);
  assert.equal(calls.length, 1);
  await assert.rejects(message.replyAudio({ format: "opus", bytes: opus }, signal), /request_failed/);
  assert.equal(calls.length, 2);
});

test("private chat verification respects throttling while outbound sends remain single attempt", async () => {
  const limited = () =>
    Response.json(
      { code: 99991400, msg: "do-not-log" },
      { status: 400, headers: { "x-ogw-ratelimit-reset": "15" } },
    );
  const { poll, calls } = fake(limited, p2p, limited);
  const throttled = (e) => e.message === "rate_limit" && e.retryAfterMs === 15000;
  await assert.rejects(poll([item()]), throttled);
  const [message] = await poll([item()]);
  await assert.rejects(message.reply("收到", signal), throttled);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["GET", "GET", "POST"],
  );
});

test("expired grants, redirects, malformed responses and transport failures never echo private fields", async () => {
  const privateDetails = "do-not-log";
  const redirected = ok({ chat_mode: "p2p" });
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const [reply, error] of [
    [() => new Response(privateDetails, { status: 401 }), "expired"],
    [() => Response.json({ code: 99991663, msg: privateDetails }, { status: 400 }), "expired"],
    [() => Response.json({ code: 99991672, msg: privateDetails }, { status: 400 }), "permissions"],
    [() => Response.json({ code: 105001, msg: privateDetails }), "request_failed"],
    [() => new Response(privateDetails, { status: 403 }), "permissions"],
    [() => new Response(privateDetails, { status: 429 }), "rate_limit"],
    [() => Response.redirect("https://example.invalid/"), "request_failed"],
    [() => redirected, "request_failed"],
    [() => new Response("{" + privateDetails), "request_failed"],
    [
      () => {
        throw Error(privateDetails);
      },
      "request_failed",
    ],
    [() => new Response("x".repeat(128 * 1024 + 1)), "response_size"],
  ]) {
    const { poll } = fake(reply);
    await assert.rejects(poll([item()], { token: privateDetails }), { message: error });
  }
});

test("voice download caps header and stream sizes and never hands an error body to ASR", async () => {
  let cancelled = false;
  const block = new Uint8Array(1024 * 1024);
  const large = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(block);
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const { poll } = fake(
    p2p,
    () => new Response(opus, { headers: { "content-length": String(8 * 1024 * 1024 + 1) } }),
    large,
    () => new Response(new TextEncoder().encode('  {"msg":"error"}')),
    () => new Response(opus, { headers: { "content-type": "text/html" } }),
    () => new Response(mp3, { headers: { "content-type": "audio/mpeg" } }),
  );
  const [message] = await poll([audio()]);
  await assert.rejects(message.loadAudio(signal), /response_size/);
  await assert.rejects(message.loadAudio(signal), /response_size/);
  assert.equal(cancelled, true);
  await assert.rejects(message.loadAudio(signal), /request_failed/);
  await assert.rejects(message.loadAudio(signal), /request_failed/);
  assert.equal((await message.loadAudio(signal)).format, "mp3");
});

test("expired messages and revoked polling or operation signals disable outstanding reply capabilities", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const session = new AbortController();
  const { poll, calls } = fake(p2p, () => new Response(new ReadableStream()), p2p);
  const [message] = await poll([audio()], { signal: session.signal });
  await assert.rejects(message.reply("答复", AbortSignal.abort(Error("private"))), {
    message: "request_failed",
  });
  const pending = message.loadAudio(signal);
  await new Promise((resolve) => setImmediate(resolve));
  session.abort(Error("private"));
  await assert.rejects(pending, { message: "request_failed" });
  await assert.rejects(message.reply("答复", signal), { message: "request_failed" });
  assert.equal(calls.length, 2);
  const [expired] = await poll([audio()]);
  t.mock.timers.tick(601_000);
  await assert.rejects(expired.reply("答复", signal), /message_expired/);
  await assert.rejects(expired.loadAudio(signal), /message_expired/);
  await assert.rejects(expired.replyAudio({ format: "opus", bytes: opus }, signal), /message_expired/);
  assert.equal(calls.length, 3);
});
