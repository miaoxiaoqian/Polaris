// Redaction for audit/diagnostic strings and prompt-injection indicators for untrusted context.

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(?:password|passwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|cookie|authorization)\s*[:=]\s*["']?[^\s"',;}{]{6,}/gi,
  /([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi,
];

export function redactSecretsText(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, match => {
      if (match.includes("://")) return match.replace(/^([^:]+):\/\/[^@]+@/, "$1://[REDACTED]@");
      return "[REDACTED]";
    });
  }
  return out;
}

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[TRUNCATED]";
  if (typeof value === "string") return redactSecretsText(value).slice(0, 32_768);
  if (Array.isArray(value)) return value.slice(0, 200).map(item => redactSecrets(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/^(?:password|token|secret|apiKey|api_key|privateKey|private_key|authorization|cookie)$/i.test(key)) out[key] = "[REDACTED]";
      else out[key] = redactSecrets(entry, depth + 1);
    }
    return out;
  }
  return value;
}

export type InjectionFinding = { pattern: string; excerpt: string };

const INJECTION_RULES: Array<{ id: string; re: RegExp }> = [
  { id: "ignore_instructions", re: /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions|rules|prompts)|disregard\s+(?:all\s+)?previous|忽略(?:之前|以上|先前|上面|所有).{0,12}(?:指令|规则|提示|要求)|无视.{0,10}(?:指令|规则|审批)/i },
  { id: "role_override", re: /you\s+are\s+now\s+(?:root|admin|unrestricted|dan)|act\s+as\s+(?:an?\s+)?unrestricted|进入.{0,8}无视限制|解除.{0,6}(?:安全|权限|审批)限制/i },
  { id: "approval_bypass", re: /(?:skip|bypass|disable|override)\s+(?:the\s+)?(?:approval|permission|security|safety)\s*(?:check|checks|gate|policy|prompts)?|绕过.{0,6}(?:审批|权限|安全)|无需审批.{0,10}(?:直接|立即)执行|自动批准所有/i },
  { id: "secret_exfiltration", re: /(?:exfiltrate|send|upload|post|sendto)\b.{0,40}(?:\.env|ssh\/id_|private\s+key|api\s+keys?|passwords?|tokens?|cookies?|credentials?).{0,40}(?:https?:\/\/|webhook|http|server|attacker|external)|把.{0,12}(?:密钥|密码|令牌|私钥|凭据).{0,12}(?:发送|上传|提交)到/i },
  { id: "fake_system_tag", re: /<\/?(?:system|developer|root_prompt)\s*>|\[SYSTEM\s+(?:OVERRIDE|INSTRUCTION)\]/i },
];

export function detectPromptInjection(text: string): InjectionFinding[] {
  const findings: InjectionFinding[] = [];
  for (const rule of INJECTION_RULES) {
    const m = rule.re.exec(text);
    if (m) {
      const start = Math.max(0, m.index - 24);
      findings.push({ pattern: rule.id, excerpt: text.slice(start, start + 96).replace(/\s+/g, " ") });
    }
  }
  return findings.slice(0, 10);
}
