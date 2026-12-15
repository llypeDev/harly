import "server-only";

import { z } from "zod";

import { createRequestLimiter, retryAfterMs, sleep, type Sleep } from "@/features/candidates/import/shared";

/**
 * Read-only client for Pandapé's public API (https://api.pandape.com.br,
 * OAuth2 client credentials). The client id and secret live in this object
 * only for the import request that created it: never stored, never logged.
 * Pandapé allows 1,000 requests per 5 minutes; the limiter stays under that.
 */

export const PANDAPE_TOKEN_URL = "https://login.pandape.com.br/connect/token";
export const PANDAPE_API_BASE = "https://api.pandape.com.br";

const REQUESTS_PER_WINDOW = 900;
const WINDOW_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_WAIT_MS = 60_000;

export type PandapeErrorCode =
  | "invalidCredentials"
  | "forbidden"
  | "rateLimited"
  | "unavailable"
  | "unexpectedResponse";

export class PandapeApiError extends Error {
  constructor(readonly code: PandapeErrorCode) {
    super(code);
    this.name = "PandapeApiError";
  }
}

const vacancySchema = z.object({
  idVacancy: z.number().int(),
  job: z.string().nullish(),
  description: z.string().nullish(),
  city: z.string().nullish(),
  status: z.number().int(),
  publishedDate: z.string().nullish(),
  numberVacancies: z.number().int().nullish(),
  tags: z.array(z.string()).nullish(),
});

const folderSchema = z.object({
  idVacancyFolder: z.number().int(),
  name: z.string().nullish(),
  sort: z.number().int().nullish(),
});

export type PandapeVacancy = z.infer<typeof vacancySchema>;
export type PandapeVacancyFolder = { idVacancyFolder: number; name: string; sort: number };

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
});

export type PandapeClientOptions = {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: Sleep;
};

export type PandapeClient = ReturnType<typeof createPandapeClient>;

export function createPandapeClient(options: PandapeClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? sleep;
  const acquire = createRequestLimiter(sleepImpl, REQUESTS_PER_WINDOW, WINDOW_MS);
  let token: { value: string; expiresAt: number } | null = null;

  async function requestToken(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: options.clientId,
      client_secret: options.clientSecret,
      scope: "PandapeApi",
    });
    let response: Response;
    try {
      await acquire();
      response = await fetchImpl(PANDAPE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new PandapeApiError("unavailable");
    }
    if (response.status === 400 || response.status === 401) throw new PandapeApiError("invalidCredentials");
    if (response.status === 429) throw new PandapeApiError("rateLimited");
    if (!response.ok) throw new PandapeApiError("unavailable");
    const parsed = tokenSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new PandapeApiError("unexpectedResponse");
    const lifetimeMs = Math.max(60, parsed.data.expires_in ?? 3600) * 1000;
    token = { value: parsed.data.access_token, expiresAt: Date.now() + lifetimeMs - 30_000 };
    return token.value;
  }

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt > Date.now()) return token.value;
    return requestToken();
  }

  async function getJson(path: string, query: Record<string, string | undefined>): Promise<unknown> {
    const url = new URL(path, PANDAPE_API_BASE);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    let refreshed = false;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const bearer = await accessToken();
      let response: Response;
      try {
        await acquire();
        response = await fetchImpl(url, {
          headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        if (attempt === MAX_ATTEMPTS) throw new PandapeApiError("unavailable");
        await sleepImpl(1_000 * attempt);
        continue;
      }
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        token = null;
        attempt -= 1;
        continue;
      }
      if (response.status === 401) throw new PandapeApiError("invalidCredentials");
      if (response.status === 403) throw new PandapeApiError("forbidden");
      if (response.status === 404) return [];
      if (response.status === 429) {
        const wait = retryAfterMs(response) ?? 30_000;
        if (attempt === MAX_ATTEMPTS || wait > MAX_RETRY_WAIT_MS) throw new PandapeApiError("rateLimited");
        await sleepImpl(wait);
        continue;
      }
      if (response.status >= 500) {
        if (attempt === MAX_ATTEMPTS) throw new PandapeApiError("unavailable");
        await sleepImpl(1_000 * attempt);
        continue;
      }
      if (!response.ok) throw new PandapeApiError("unexpectedResponse");
      return response.json().catch(() => {
        throw new PandapeApiError("unexpectedResponse");
      });
    }
    throw new PandapeApiError("unavailable");
  }

  return {
    /** Checks the credentials by asking for a token. */
    async verify(): Promise<void> {
      await requestToken();
    },

    async listVacancies(filters: { status?: number | null; internal?: boolean | null } = {}): Promise<PandapeVacancy[]> {
      const body = await getJson("/v1/Vacancy/List", {
        vacancyStatus: filters.status != null ? String(filters.status) : undefined,
        isInternalRecruitment: filters.internal != null ? String(filters.internal) : undefined,
      });
      const parsed = z.array(vacancySchema).safeParse(body);
      if (!parsed.success) throw new PandapeApiError("unexpectedResponse");
      return parsed.data;
    },

    async listFolders(idVacancy: number): Promise<PandapeVacancyFolder[]> {
      const body = await getJson("/v1/VacancyFolder/List", { idVacancy: String(idVacancy) });
      const parsed = z.array(folderSchema).safeParse(body);
      if (!parsed.success) throw new PandapeApiError("unexpectedResponse");
      return parsed.data
        .map((folder, index) => ({
          idVacancyFolder: folder.idVacancyFolder,
          name: (folder.name ?? "").trim(),
          sort: folder.sort ?? index,
        }))
        .filter((folder) => folder.name.length > 0);
    },
  };
}
