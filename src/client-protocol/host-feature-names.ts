// The shared protocol advertises these Host features in every Bot process.
// Keep their wire names independent of the Host request and response schemas.
export const CONVERSATION_PINS_CAPABILITY = "conversation-pins.v1";
export const CROSS_HOST_FOLDER_ORDER_CAPABILITY = "cross-host-folder-order.v1";
export const CONVERSATION_BOT_COMMS_CAPABILITY = "conversations.bot-comms.v1";
export const WORKBENCH_HOST_COPY_CAPABILITY = "workbench.host-copy.v1";
export const PAIRING_INVITES_CAPABILITY = "pairing-invites.v1";
export const ATTACHMENT_ADMIN_CAPABILITY = "attachments.admin.v1";
export const HOST_RESOURCES_CAPABILITY = "host.resources.v1" as const;
export const WORKSPACE_FILES_CAPABILITY = "workspace.files.v1";
export const WORKSPACE_FILES_DISPLAY_PATH_CAPABILITY = "workspace.files.display-path.v1";
export const WORKSPACE_FILES_DOWNLOAD_CAPABILITY = "workspace.files.download.v1";
export const HOST_BALANCE_RESOURCES_CAPABILITY = "host.balance-resources.v1";
export const HOST_TERMINAL_CAPABILITY = "host.terminal.v1" as const;
export const HOST_CLOUDFLARE_CAPABILITY = "host-routes.cloudflare.v1";
export const LOCAL_PLUGIN_PROOF_CAPABILITY = "plugins.local-file-proof.v1" as const;
export const OFFICIAL_PLUGIN_CATALOG_CAPABILITY = "plugins.official-catalog.v1" as const;
export const HOST_ROUTE_SELF_CHECK_CAPABILITY = "host-routes.self-check.v1";
