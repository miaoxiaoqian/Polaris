// Shared by the lightweight first-run page and the durable directory.
// Keep the database and channel names stable across client upgrades.
export const HOST_DIRECTORY = "tarocub-hosts-v1";
export const hostChangeChannel = (name = HOST_DIRECTORY) => `${name}:changed`;
