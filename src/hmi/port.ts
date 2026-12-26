// =============================================================================
// SYNWAVE - src/hmi/port.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The serial port of the screen: its native USB (USB Serial/JTAG, vendor 303a, product 1001). No native module: on
// Linux the device is set with stty and read without blocking; on Windows a PowerShell process relays the COM port.
import { execFile, execFileSync, spawn } from "node:child_process";
import { closeSync, constants, existsSync, openSync, readdirSync, readFileSync, readSync, writeSync } from "node:fs";

export const VENDOR = "303a";
export const PRODUCT = "1001";

export interface Port {
  /** What has arrived; empty when nothing has. Throws when the port is gone. */
  read(): Buffer;
  /** True while the last write has not left yet: nothing else is written then. */
  busy(): boolean;
  write(bytes: Buffer): void;
  close(): void;
}

/** The COM ports named in the device names of Windows, such as "USB Serial Device (COM4)". */
export function comPortsOf(names: string): string[] {
  return [...new Set([...names.matchAll(/\((COM[0-9]{1,3})\)/g)].map((match) => match[1]!))];
}

export function linuxPorts(sys: string): string[] {
  const found: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(sys).filter((name) => name.startsWith("ttyACM"));
  } catch {
    return found;
  }
  for (const name of names) {
    try {
      const id = (file: string) => readFileSync(`${sys}/${name}/device/../${file}`, "utf8").trim().toLowerCase();
      if (id("idVendor") === VENDOR && id("idProduct") === PRODUCT) found.push(`/dev/${name}`);
    } catch {
      // not a USB device
    }
  }
  return found;
}

const WINDOWS_QUERY = `(Get-CimInstance Win32_PnPEntity -Filter "PNPDeviceID LIKE 'USB%VID_${VENDOR.toUpperCase()}&PID_${PRODUCT}%'").Name`;

/** The ports a screen may be on. Nothing is opened. */
export async function findPorts(platform: string = process.platform): Promise<string[]> {
  // the fixed name of the udev rule wins: it also says on which physical USB port the screen is
  if (platform !== "win32") return existsSync("/dev/synwave-hmi") ? ["/dev/synwave-hmi"] : linuxPorts("/sys/class/tty");
  return new Promise((done) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUERY], { timeout: 15_000, windowsHide: true },
      (error, stdout) => done(error ? [] : comPortsOf(stdout)));
  });
}

function openDevice(path: string): Port {
  const fd = openSync(path, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK);
  try {
    // without hang-up on close, so that closing does not move DTR and RTS (they reset the screen)
    execFileSync("stty", ["-F", path, "raw", "-echo", "-hupcl", "clocal"], { timeout: 5000 });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  const buffer = Buffer.alloc(4096);
  let pending: Buffer = Buffer.alloc(0);
  let stuckSince = 0;
  const flush = () => {
    while (pending.length > 0) {
      let sent = 0;
      try {
        sent = writeSync(fd, pending);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
      }
      if (sent === 0) {
        stuckSince ||= Date.now();
        if (Date.now() - stuckSince > 2000) throw new Error("the screen does not read");
        return;
      }
      stuckSince = 0;
      pending = pending.subarray(sent);
    }
  };
  return {
    read() {
      flush();
      const parts: Buffer[] = [];
      for (let turns = 0; turns < 16; turns++) {
        let got = 0;
        try {
          got = readSync(fd, buffer, 0, buffer.length, null);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EAGAIN") break;
          throw error;
        }
        if (got === 0) throw new Error("the port is closed");
        parts.push(Buffer.from(buffer.subarray(0, got)));
      }
      return Buffer.concat(parts);
    },
    busy: () => pending.length > 0,
    write(bytes) {
      pending = Buffer.concat([pending, bytes]);
      flush();
    },
    close: () => closeSync(fd),
  };
}

/** Relays a COM port over its own input and output; it ends when either side does. */
export function relayScript(port: string): string {
  if (!/^COM[0-9]{1,3}$/.test(port)) throw new Error("not a COM port");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$p = New-Object System.IO.Ports.SerialPort '${port}', 115200`,
    "$p.ReadTimeout = 200",
    "$p.WriteTimeout = 2000",
    "$p.Open()",
    "$in = [Console]::OpenStandardInput()",
    "$out = [Console]::OpenStandardOutput()",
    "$up = $in.CopyToAsync($p.BaseStream)",
    "$buffer = New-Object byte[] 4096",
    "while (-not $up.IsCompleted) {",
    "  try { $n = $p.Read($buffer, 0, 4096) } catch [System.TimeoutException] { continue }",
    "  if ($n -gt 0) { $out.Write($buffer, 0, $n); $out.Flush() }",
    "}",
    "$p.Close()",
  ].join("\n");
}

function openCom(path: string): Port {
  const child = spawn("powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(relayScript(path), "utf16le").toString("base64")],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  let received: Buffer[] = [];
  let gone = false;
  child.stdout.on("data", (data: Buffer) => received.push(data));
  child.on("error", () => (gone = true));
  child.on("exit", () => (gone = true));
  child.stdin.on("error", () => (gone = true));
  return {
    read() {
      if (gone && received.length === 0) throw new Error("the port is closed or in use");
      const data = Buffer.concat(received);
      received = [];
      return data;
    },
    busy: () => child.stdin.writableLength > 0,
    write: (bytes) => void child.stdin.write(bytes),
    close() {
      child.stdin.end();
      setTimeout(() => child.kill(), 1000).unref();
    },
  };
}

export function openPort(path: string): Port {
  return /^COM[0-9]{1,3}$/.test(path) ? openCom(path) : openDevice(path);
}
