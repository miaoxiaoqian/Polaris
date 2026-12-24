import { z } from "zod";

// Connection setup validates IDs without loading the entire chat protocol.
export const idSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
