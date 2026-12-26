// Run before any schema is created. The client CSP disallows generated
// code, and even Zod's caught feature probe emits a policy violation.
import { config } from "zod/v4/core";

config({ jitless: true });
