# Polaris in a browser

[Project home](../../README.en.md) · [简体中文](web-client.zh-CN.md)

## Pair a local browser

1. Follow the build instructions on the project home page. From the repository root, run `node task-plugin/start.mjs --smoke`. The temporary host exits after checking the browser invitation and access controls.
2. Run `node task-plugin/start.mjs` in an interactive terminal. Press Enter to skip external channels. If the host already exists, request a new browser invitation when prompted.
3. Open the one-time loopback link on the same computer. Request pairing and enter the eight digits shown in your own browser into the host terminal. Keep the link and code private.
4. Keep the terminal open. Open Tasks, add a personal to-do and try setting a deadline, editing notes and checking it off. Configure an agent on the host when you want to delegate.
5. For help choosing an agent, open the task and send it to SuperAgent. In manual mode, review the target and acceptance criteria, confirm the assignment, then dispatch from the task. Accept the result or request changes on the same task.
6. Press Ctrl+C to stop the local service. Revoke browser access separately in device management if needed.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The page disappears after the smoke test | Start the persistent host without `--smoke`. |
| The page opens but the task endpoint returns 401 | Check that the current browser profile has been paired. The endpoint rejects anonymous requests. |
| A loopback link fails on another computer | A loopback address points to the device opening it. Use a separately configured remote connection. |
| Missing drafts after switching profiles | Reconnect to the same host to check registered tasks. SuperAgent drafts and history stay in the original profile. Unsaved task edits only live in the current page. |

## Remote access

Identify the host and the viewing device first. Use a trusted HTTPS origin and device authorization. Never forward a local invitation or expose the local listener directly. Revoke access on shared devices after use.

See [host networking](host-deployment.md) and [relay deployment](vps-relay-manual.md). The local smoke test does not verify a remote deployment.
