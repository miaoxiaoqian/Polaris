import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { parsePacket } from "../../src/hub/task-panel/inbox.ts";
import { Weixin } from "../../src/hub/task-panel/channels.ts";
import { weixinBaseInfo, weixinHeaders, weixinMobile } from "../../src/hub/task-panel/weixin-mobile.ts";

const base = "https://ilinkai.weixin.qq.com";
const cdn = "https://novac2c.cdn.weixin.qq.com/c2c/";
const user = "mobile-test@im.wechat";
const bot = "fixture@im.bot";
const context = "offline-context";
const token = "offline-credential";
const signal = new AbortController().signal;
const settings = (transport = async () => assert.fail("unexpected call")) => ({
  base,
  user,
  bot,
  token,
  sinceMs: Date.now() - 3600000,
  signal,
  transport,
});
const textItem = (text) => ({ type: 1, text_item: { text } });
const incoming = (extra = {}) => ({
  message_id: "mobile-1",
  create_time_ms: Date.now(),
  message_type: 1,
  message_state: 2,
  from_user_id: user,
  to_user_id: bot,
  context_token: context,
  item_list: [textItem("测试")],
  ...extra,
});
const voice = (content) => incoming({ item_list: [{ type: 3, voice_item: content }] });
// Container signatures and zero-filled placeholders only. No recorded or playable media.
const audio = { format: "mp3", bytes: Buffer.concat([Buffer.from("ID3"), Buffer.alloc(29)]) };
const silk = Buffer.concat([Buffer.from("\x02#!SILK_V3"), Buffer.alloc(22)]);
const key = Buffer.alloc(16, 7);
const media = { encrypt_type: 1, aes_key: key.toString("base64"), encrypt_query_param: "a+b&c=" };

test("getupdates keeps ordinary intake read-only and routes a mobile request only once", async () => {
  const calls = [];
  const request = incoming({ item_list: [textItem("待办：核对原型")] });
  const binding = { base, bot, user, token };
  const transport = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/getupdates"))
      return Response.json({
        ret: 0,
        get_updates_buf: "next",
        msgs: [request, { ...request, message_id: "room", group_id: "g" }],
      });
    return Response.json({ ret: 0 });
  };
  const ordinary = await new Weixin(binding, transport).poll("previous", signal);
  assert.equal(ordinary.mobile, undefined);
  assert.equal(ordinary.items.length, 1);
  assert.ok(!JSON.stringify(ordinary).includes(context));
  const mobile = { mode: "tasks", agents: [], notify: false, voice: false, sinceMs: request.create_time_ms };
  const page = await new Weixin({ ...binding, mobile }, transport).poll("previous", signal);
  assert.equal(page.pos, "next");
  assert.equal(page.mobile.length, 1);
  assert.equal(page.mobile[0].text, "待办：核对原型");
  assert.deepEqual(page.items, []);
  assert.equal(calls.length, 2);
  for (const { url, init } of calls) {
    assert.equal(url, base + "/ilink/bot/getupdates");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.deepEqual(JSON.parse(init.body), { get_updates_buf: "previous", base_info: weixinBaseInfo });
  }
  await page.mobile[0].reply("已添加", signal);
  assert.equal(calls[2].url, base + "/ilink/bot/sendmessage");
  assert.equal(JSON.parse(calls[2].init.body).msg.context_token, context);
});

test("iLink polling preserves long IDs and binds a text reply to that exact case-sensitive sender and context", async () => {
  const calls = [];
  const options = settings(async (url, init) => {
    calls.push({ url, init });
    return Response.json({ message_id: "17776665554443332222" });
  });
  const items = [incoming({ item_list: [textItem(" 第一条"), textItem("第二条 ")] })];
  const raw = JSON.stringify({ ret: 0, get_updates_buf: "next", msgs: items }).replace(
    '"mobile-1"',
    "17776665554443332221",
  );
  const packet = parsePacket(raw);
  const [m] = await weixinMobile([...packet.msgs, ...packet.msgs], options);
  assert.equal(m.id, "17776665554443332221");
  assert.equal(m.text, "第一条\n第二条");
  assert.equal(calls.length, 0);
  assert.ok(!JSON.stringify(m).includes(context));
  assert.ok(!JSON.stringify(m).includes(token));
  options.user = "other";
  packet.msgs[0].context_token = "different";
  await m.reply("收到", signal);
  const [{ url, init }] = calls;
  assert.equal(url, base + "/ilink/bot/sendmessage");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(init.credentials, "omit");
  assert.equal(init.headers.AuthorizationType, "ilink_bot_token");
  assert.equal(init.headers.Authorization, "Bearer " + token);
  assert.equal(init.headers["iLink-App-Id"], "bot");
  assert.equal(init.headers["iLink-App-ClientVersion"], String(3 << 16));
  assert.match(Buffer.from(init.headers["X-WECHAT-UIN"], "base64").toString(), /^\d+$/);
  assert.deepEqual(weixinHeaders(false), {
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": String(3 << 16),
  });
  const { base_info, msg } = JSON.parse(init.body);
  assert.deepEqual(base_info, weixinBaseInfo);
  assert.match(base_info.bot_agent, /^Polaris\//);
  assert.ok(msg.client_id);
  assert.deepEqual(msg, {
    from_user_id: "",
    to_user_id: user,
    client_id: msg.client_id,
    message_type: 2,
    message_state: 2,
    context_token: context,
    item_list: [textItem("收到")],
  });
});

test("only complete, recent private messages to the bound bot qualify", async () => {
  const forbidden = [
    { message_type: 2 },
    { message_state: 1 },
    { from_user_id: user.toUpperCase() },
    { to_user_id: "other" },
    { to_user_id: undefined },
    { context_token: "" },
    { context_token: "a\nb" },
    { group_id: "g" },
    { room_id: "r" },
    { chatroom_id: "r" },
    { is_group: true },
    { chat_type: "group" },
    { delete_time_ms: 1 },
    { create_time_ms: Date.now() - 601000 },
    { create_time_ms: Date.now() + 65000 },
    { create_time_ms: undefined },
    { message_id: Number.MAX_SAFE_INTEGER + 1 },
    { message_id: "" },
    { item_list: [] },
    { item_list: [null] },
    { item_list: [{ ...textItem("未完成"), is_completed: false }] },
    { item_list: [textItem("待办"), { type: 4, file_item: {} }] },
  ];
  assert.deepEqual(await weixinMobile([null, ...forbidden.map(incoming)], settings()), []);
  const sample = incoming();
  for (const bad of [
    { sinceMs: sample.create_time_ms + 1 },
    { base: base + ".invalid" },
    { base: "http://ilinkai.weixin.qq.com" },
    { base: cdn.slice(0, -5) },
    { token: "bad\nheader" },
    { signal: AbortSignal.abort() },
  ])
    assert.deepEqual(await weixinMobile([sample], { ...settings(), ...bad }), []);
  const group = "group@chatroom";
  assert.deepEqual(
    await weixinMobile([incoming({ from_user_id: group })], { ...settings(), user: group }),
    [],
  );
  const rows = await weixinMobile([sample, sample], settings());
  assert.equal(rows.length, 1);
});

test("voice transcript wins without a CDN request, otherwise load only validated encrypted audio on demand", async () => {
  const call = [];
  const cipher = createCipheriv("aes-128-ecb", key, null);
  const encrypted = Buffer.concat([cipher.update(silk), cipher.final()]);
  const conf = settings(async (url, init) => {
    call.push({ url, init });
    return new Response(encrypted);
  });
  const [withText] = await weixinMobile([voice({ text: " 转写内容 ", media })], conf);
  assert.equal(withText.voice, true);
  assert.equal(withText.text, "转写内容");
  assert.equal(withText.loadAudio, undefined);
  const [raw] = await weixinMobile([voice({ encode_type: 6, media })], conf);
  assert.equal(call.length, 0);
  assert.deepEqual(await raw.loadAudio(signal), { format: "silk", bytes: silk });
  const [{ url, init }] = call;
  assert.equal(url, cdn + "download?encrypted_query_param=a%2Bb%26c%3D");
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "error");
  assert.equal(init.headers, undefined);
  const full_url = cdn + "download?signed=fixed";
  const aes_key = Buffer.from(key.toString("hex")).toString("base64");
  const [hex] = await weixinMobile([voice({ media: { ...media, full_url, aes_key } })], conf);
  assert.deepEqual(await hex.loadAudio(signal), { format: "silk", bytes: silk });
  assert.equal(call[1].url, full_url);
  const [wrong] = await weixinMobile([voice({ encode_type: 7, media })], conf);
  await assert.rejects(wrong.loadAudio(signal));
});

test("replyAudio uploads a bounded encrypted file without exposing credentials to the CDN", async () => {
  const requests = [];
  const conf = settings(async (url, init) => {
    requests.push({ url, init });
    if (requests.length === 1) return Response.json({ upload_param: "x+y/z=" });
    if (requests.length === 2)
      return new Response(null, { headers: { "x-encrypted-param": "download-parameter" } });
    return Response.json({ ret: 0 });
  });
  const [m] = await weixinMobile([voice({ text: "测试" })], conf);
  assert.deepEqual(m.audioFormats, ["mp3", "opus"]);
  await m.replyAudio(audio, signal);
  assert.equal(requests.length, 3);
  const [ticket, upload, reply] = requests;
  assert.ok(requests.every(({ init }) => init.redirect === "error" && init.method === "POST"));
  assert.equal(ticket.url, base + "/ilink/bot/getuploadurl");
  const meta = JSON.parse(ticket.init.body);
  assert.equal(meta.to_user_id, user);
  assert.equal(meta.media_type, 3);
  assert.equal(meta.no_need_thumb, true);
  assert.equal(meta.rawsize, audio.bytes.length);
  assert.equal(meta.rawfilemd5, createHash("md5").update(audio.bytes).digest("hex"));
  assert.equal(meta.filesize, audio.bytes.length + 16);
  assert.match(meta.filekey, /^[a-f0-9]{32}$/);
  assert.equal(upload.url, cdn + "upload?encrypted_query_param=x%2By%2Fz%3D&filekey=" + meta.filekey);
  assert.deepEqual(upload.init.headers, { "Content-Type": "application/octet-stream" });
  const decipher = createDecipheriv("aes-128-ecb", Buffer.from(meta.aeskey, "hex"), null);
  assert.deepEqual(Buffer.concat([decipher.update(upload.init.body), decipher.final()]), audio.bytes);
  assert.equal(reply.url, base + "/ilink/bot/sendmessage");
  const { msg } = JSON.parse(reply.init.body);
  assert.equal(msg.to_user_id, user);
  assert.equal(msg.context_token, context);
  assert.deepEqual(msg.item_list, [
    {
      type: 4,
      file_item: {
        file_name: "Polaris.mp3",
        len: String(audio.bytes.length),
        media: {
          encrypt_type: 1,
          encrypt_query_param: "download-parameter",
          aes_key: Buffer.from(meta.aeskey).toString("base64"),
        },
      },
    },
  ]);
});

test("an Opus attachment uses a verified upload URL and still targets the same conversation", async () => {
  const upload_full_url = cdn + "upload?ticket=fixed";
  const calls = [];
  const [m] = await weixinMobile(
    [incoming()],
    settings(async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) return Response.json({ upload_full_url });
      if (calls.length === 2) return new Response(null, { headers: { "x-encrypted-param": "opaque" } });
      return Response.json({ ret: 0 });
    }),
  );
  await m.replyAudio({ format: "opus", bytes: Buffer.from("OggS\x00OpusHead") }, signal);
  assert.equal(calls[1].url, upload_full_url);
  const { msg } = JSON.parse(calls[2].init.body);
  assert.equal(msg.to_user_id, user);
  assert.equal(msg.context_token, context);
  assert.equal(msg.item_list[0].file_item.file_name, "Polaris.opus");
});

test("refuse off-host media, redirects, oversized streams, invalid keys, and unconfirmed uploads", async () => {
  const urls = [
    "https://external.invalid/c2c/",
    "http://novac2c.cdn.weixin.qq.com/c2c/",
    "https://novac2c.cdn.weixin.qq.com.invalid/c2c/",
    base + "/c2c/",
    cdn + "../",
  ];
  for (const url of urls) {
    let calls = 0;
    const conf = settings(async () => {
      calls++;
      return Response.json({ upload_full_url: url + "upload?secret=1", upload_param: "fallback" });
    });
    const [m] = await weixinMobile(
      [voice({ media: { ...media, full_url: url + "download?secret=2" } })],
      conf,
    );
    await assert.rejects(m.loadAudio(signal));
    assert.equal(calls, 0);
    await assert.rejects(m.replyAudio(audio, signal));
    assert.equal(calls, 1);
  }
  for (const bad of [{ aes_key: "bad" }, { encrypt_type: 2 }]) {
    const [m] = await weixinMobile([voice({ media: { ...media, ...bad } })], settings());
    assert.equal(m.loadAudio, undefined);
  }
  for (const response of [
    new Response(null, { status: 302, headers: { location: "https://external.invalid" } }),
    new Response(null, { headers: { "content-length": String(10 * 1024 * 1024) } }),
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 17));
          controller.close();
        },
      }),
    ),
    new Response("not audio"),
  ]) {
    const [m] = await weixinMobile(
      [voice({ media })],
      settings(async () => response),
    );
    await assert.rejects(m.loadAudio(signal), /^Error: weixin_mobile_failed$/);
  }
  let calls = 0;
  const [m] = await weixinMobile(
    [incoming()],
    settings(async () =>
      ++calls === 1 ? Response.json({ upload_full_url: cdn + "upload?secure=1" }) : new Response(null),
    ),
  );
  await assert.rejects(m.replyAudio(audio, signal));
  assert.equal(calls, 2);
});

test("stop reading a stalled or oversized stream immediately instead of waiting for the whole body", async () => {
  for (const abort of [true, false]) {
    const controller = new AbortController();
    let cancelled = false;
    const body = new ReadableStream(
      {
        pull(stream) {
          if (abort) controller.abort(token);
          else stream.enqueue(new Uint8Array(1024 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const [m] = await weixinMobile(
      [voice({ media })],
      settings(async () => new Response(body)),
    );
    await assert.rejects(m.loadAudio(controller.signal), /^Error: weixin_mobile_failed$/);
    assert.equal(cancelled, true);
  }
});

test("stale replies, aborted calls, invalid audio and opaque transport errors never disclose the private message", async (t) => {
  for (const failure of [
    async () => {
      throw new Error(token + context);
    },
    async () => Response.json({ ret: 1, errmsg: token }),
    async () => Response.json({ ret: 0, errcode: -14, errmsg: token }),
    async () => new Response(context),
    async () => Response.json({}),
    async () => new Response(null, { status: 401 }),
    async () => new Response("x".repeat(65537)),
  ]) {
    const [m] = await weixinMobile([incoming()], settings(failure));
    await assert.rejects(m.reply("测试", signal), /^Error: (?:weixin_mobile_failed|expired)$/);
  }
  let count = 0;
  const [m] = await weixinMobile(
    [incoming()],
    settings(async () => {
      count++;
      return Response.json({ ret: 0 });
    }),
  );
  await assert.rejects(m.reply("文本", AbortSignal.abort(token)));
  await assert.rejects(m.replyAudio({ ...audio, format: "../tmp" }, signal));
  await assert.rejects(m.replyAudio({ ...audio, bytes: Buffer.from("invalid") }, signal));
  await assert.rejects(m.replyAudio({ ...audio, bytes: new Uint8Array(8 * 1024 * 1024 + 1) }, signal));
  const later = Date.now() + 601000;
  t.mock.method(Date, "now", () => later);
  await assert.rejects(m.reply("文本", signal));
  assert.equal(count, 0);
});
