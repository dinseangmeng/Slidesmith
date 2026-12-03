export type ExecResult = { code: number; stdout: string; stderr: string };

export async function run(cmd: string[], opts: { timeoutMs?: number; cwd?: string } = {}): Promise<ExecResult> {
  const proc = Bun.spawn(cmd, { cwd: opts.cwd, stdout: "pipe", stderr: "pipe" });
  let timer: Timer | undefined;
  if (opts.timeoutMs) timer = setTimeout(() => proc.kill(), opts.timeoutMs);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);
  return { code, stdout, stderr };
}

export async function runOrThrow(cmd: string[], opts: { timeoutMs?: number; cwd?: string } = {}): Promise<string> {
  const res = await run(cmd, opts);
  if (res.code !== 0) throw new Error(`${cmd[0]} failed (${res.code}): ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout;
}

export async function hasCommand(name: string): Promise<boolean> {
  return Bun.which(name) !== null;
}

export function findSoffice(): string | null {
  const candidates = [
    "soffice",
    "libreoffice",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
  ];
  for (const c of candidates) {
    const found = Bun.which(c);
    if (found) return found;
  }
  return null;
}
