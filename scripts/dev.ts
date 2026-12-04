const apiPort = Number(process.env.PORT ?? 3030);

async function portInUse(port: number): Promise<boolean> {
  try {
    const probe = Bun.serve({ port, fetch: () => new Response("") });
    probe.stop(true);
    return false;
  } catch {
    return true;
  }
}

if (await portInUse(apiPort)) {
  const owner = Bun.spawnSync(["lsof", "-nP", `-iTCP:${apiPort}`, "-sTCP:LISTEN"]).stdout.toString().trim();
  console.error(`Port ${apiPort} is already in use, so the API server cannot start.${owner ? `\n${owner}` : ""}\nStop that process (kill <PID>) or run with another port: PORT=3031 bun run dev`);
  process.exit(1);
}

const procs = [
  Bun.spawn(["bun", "--watch", "src/server.ts"], { env: { ...process.env, SLIDESMITH_WORKER_IN_PROCESS: "0" }, stdout: "inherit", stderr: "inherit", stdin: "inherit" }),
  Bun.spawn(["bun", "src/worker.ts"], { stdout: "inherit", stderr: "inherit" }),
  Bun.spawn(["bun", "run", "dev"], { cwd: "web", stdout: "inherit", stderr: "inherit" }),
];

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) p.kill();
  process.exit(code);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

const first = await Promise.race(procs.map((p, i) => p.exited.then((code) => ({ i, code }))));
console.error(`${first.i === 0 ? "API server" : "Vite"} exited with code ${first.code}`);
stop(first.code ?? 1);

export {};
