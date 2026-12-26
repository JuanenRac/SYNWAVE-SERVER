// =============================================================================
// SYNWAVE - src/audioRoutes.ts
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// /api/audio: meters and listening at chosen points of the audio path. Every role that reads may look and, when
// listening is switched on, listen: one point at a time for each token or session. Who configures switches it. The
// audio is heard by the device that asks for it; nothing here reaches a transmitter.
import express, { type Request, type Response, type Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Api } from "./api.ts";
import { decodedOf, POINTS, processorSource, SAMPLE_RATE, stationLevels, stationSource, stationsOf, toneChunk, type AudioSource, type Level, type Point } from "./audioPoints.ts";
import { featuresOf } from "./equipment.ts";
import { ApiError } from "./errors.ts";
import { frame, PROCESSOR_CATALOG, unitIdOf } from "./processor.ts";
import { authorise, permissionsOf, type Identity } from "./security.ts";
import { askStations, openStations } from "./stations.ts";

const CHUNK_MS = 100;
const RECHECK_MS = 5_000;
export const LISTENERS_MAX = 8;

export function audioRoutes(api: Api): Router {
  const router = express.Router();
  const small = express.json({ limit: "1kb" });
  const stations = () => api.system.config.stations;
  /** One sounding point for each token or session: the next one ends the one before. */
  const sounding = new Map<string, Response>();
  let seq = 0;
  const refused = (response: Response, thrown: unknown) => {
    const answer = api.refusal(thrown);
    response.status(answer.status).set("Cache-Control", "no-store").json(answer.body);
  };
  const limit = (most: number) => rateLimit({
    windowMs: 60_000, limit: most, standardHeaders: false, legacyHeaders: false,
    keyGenerator: (request) => ipKeyGenerator(api.clientAddress(request)),
    handler: (_request, response) => refused(response, new ApiError("RATE_LIMITED")),
  });
  const reader = (request: Request): Identity => {
    const identity = api.authenticate(api.clientAddress(request), request.headers.authorization, false, true);
    authorise(api.security, identity, "read");
    return identity;
  };

  const units = (): string[] => (["fm", "dab"] as const).filter((band) => featuresOf(api.system.equipment.purpose)[band])
    .flatMap((band) => Array.from({ length: PROCESSOR_CATALOG.bands[band].channels }, (_item, index) => `${band}:${index + 1}`));

  /** The stations of the service; none when it is not set up or does not answer. */
  const stationList = async () => {
    if (stations().url === "") return [];
    try {
      return stationsOf(await askStations(stations(), "GET", "/status"));
    } catch {
      return [];
    }
  };
  const sourceOf = async (value: unknown): Promise<AudioSource> => {
    const unit = unitIdOf(value);
    if (unit !== null && units().includes(unit.id)) return processorSource(unit.id);
    const found = typeof value === "string" ? /^station:([0-9]{1,2})$/.exec(value) : null;
    const station = found === null ? undefined : (await stationList()).find((one) => one.id === Number(found[1]));
    if (station === undefined) throw new ApiError("NOT_FOUND");
    return stationSource(station);
  };
  const meterFrame = (unit: string) => frame(api.system.processor.unit(unit), api.system.clock.mono(), ++seq, api.system.clock.wall().toISOString());

  const levelsOf = async (source: AudioSource): Promise<Level[]> => {
    if (source.kind === "processor") {
      const read = meterFrame(source.id);
      return source.points.map(({ point, simulated }) => {
        const side = point === "processor_in" ? read.input : read.output;
        return { point, simulated, peak_dbfs: [side.peak_dbfs[0]!, side.peak_dbfs[1]!], rms_dbfs: [side.rms_dbfs[0]!, side.rms_dbfs[1]!] };
      });
    }
    api.system.stationSwitches.need("levels");
    const answer = await askStations(stations(), "GET", "/levels");
    const measured = stationLevels(answer, Number(source.id.slice("station:".length)));
    return source.points.map(({ point, simulated }) => {
      const levels = point === "encoder_out" ? decodedOf(measured) : measured;
      return { point, simulated, peak_dbfs: levels.peak, rms_dbfs: levels.rms };
    });
  };

  router.get("/", limit(600), async (request: Request, response: Response) => {
    try {
      reader(request);
      const sources = [...(await stationList()).map(stationSource), ...units().map(processorSource)];
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ listen: api.system.audioListen.listen, sources }).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.get("/meters", limit(1200), async (request: Request, response: Response) => {
    try {
      reader(request);
      const source = await sourceOf(request.query.source);
      const points = await levelsOf(source);
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ source: source.id, points }).body);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  router.post("/settings", limit(60), async (request: Request, response: Response) => {
    let identity: Identity;
    try {
      identity = api.authenticate(api.clientAddress(request), request.headers.authorization);
    } catch (thrown) {
      refused(response, thrown);
      return;
    }
    const audit = (outcome: string) => api.system.record({ actor: identity.actor, role: identity.role, action: "audio.listen", target: "audio", outcome });
    try {
      const permissions = permissionsOf(api.security, identity);
      if (!permissions.configure.includes(identity.role) && !permissions.administer.includes(identity.role)) throw new ApiError("PERMISSION_DENIED");
      await new Promise<void>((done, fail) => small(request, response, (error?: unknown) => (error ? fail(new ApiError("INVALID_SCHEMA")) : done())));
      api.system.audioListen.set(request.body as unknown);
      // switching listening off ends what is sounding
      if (!api.system.audioListen.listen) for (const open of sounding.values()) open.destroy();
      audit("ACCEPTED");
      response.status(200).set("Cache-Control", "no-store").json(api.reply({ listen: api.system.audioListen.listen }).body);
    } catch (thrown) {
      audit(String((thrown as ApiError).code ?? "INTERNAL_FAULT"));
      refused(response, thrown);
    }
  });

  router.get("/listen", limit(60), async (request: Request, response: Response) => {
    try {
      reader(request);
      const authorization = request.headers.authorization ?? "";
      if (!api.system.audioListen.listen) {
        throw new ApiError("INVALID_STATE", "Listening is switched off.", { reason: "feature_off", feature: "audio_listen" });
      }
      const source = await sourceOf(request.query.source);
      const point = source.points.find((one) => one.point === request.query.point);
      if (point === undefined || !(POINTS as readonly string[]).includes(point.point)) throw new ApiError("NOT_FOUND");
      if (!sounding.has(authorization) && sounding.size >= LISTENERS_MAX) throw new ApiError("BUSY");
      // the audio of a station that the service hands over is passed on as it comes
      let real: Awaited<ReturnType<typeof openStations>> | null = null;
      if (source.kind === "station") {
        api.system.stationSwitches.need("listen");
        if (!point.simulated) {
          real = await openStations(stations(), "GET", `/listen/${source.id.slice("station:".length)}`, undefined, 15_000);
          if (real.statusCode !== 200) {
            real.destroy();
            throw new ApiError("BUSY");
          }
        }
      }
      sounding.get(authorization)?.destroy();
      sounding.set(authorization, response);
      response.status(200).set({
        "Cache-Control": "no-store", "Content-Type": "application/octet-stream",
        "X-Audio-Format": `s16le; rate=${SAMPLE_RATE}; channels=2`, "X-Audio-Simulated": String(point.simulated),
      });
      const recheck = setInterval(() => {
        if (!api.stillReads(authorization) || !api.system.audioListen.listen) response.destroy();
      }, RECHECK_MS);
      let tone: ReturnType<typeof setInterval> | null = null;
      response.on("close", () => {
        clearInterval(recheck);
        if (tone !== null) clearInterval(tone);
        real?.destroy();
        if (sounding.get(authorization) === response) sounding.delete(authorization);
      });
      if (real !== null) {
        real.on("error", () => response.destroy());
        real.pipe(response);
        return;
      }
      response.flushHeaders();
      let from = 0;
      const samples = (SAMPLE_RATE * CHUNK_MS) / 1000;
      tone = setInterval(() => {
        // a client that does not read misses sound instead of piling it up
        if (response.writableLength > samples * 16) return;
        const unit = source.kind === "processor" ? meterFrame(source.id) : null;
        const rms = unit === null ? -20 : (point.point === "processor_in" ? unit.input : unit.output).rms_dbfs[0]!;
        response.write(toneChunk(point.point as Point, rms, from, samples));
        from += samples;
      }, CHUNK_MS);
    } catch (thrown) {
      refused(response, thrown);
    }
  });

  return router;
}
