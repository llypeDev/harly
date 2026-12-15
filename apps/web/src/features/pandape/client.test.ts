import { describe, expect, it, vi } from "vitest";

import { createPandapeClient, PANDAPE_TOKEN_URL, PandapeApiError } from "./client";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function setup(responses: Array<(url: string, init?: RequestInit) => Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected call ${url}`);
    return next(url, init);
  });
  const client = createPandapeClient({
    clientId: "synthetic-client",
    clientSecret: "synthetic-secret",
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleepImpl: async () => undefined,
  });
  return { client, calls };
}

const token = () => json({ access_token: "token-1", expires_in: 3600 });

describe("Pandapé client", () => {
  it("gets a client-credentials token and lists vacancies with filters", async () => {
    const { client, calls } = setup([
      token,
      () =>
        json([
          { idVacancy: 1234567, job: "Vendedor(a)", description: "Texto", city: "Porto Alegre", status: 2, publishedDate: "2026-11-01T10:00:00", numberVacancies: 2, tags: ["varejo"] },
        ]),
    ]);
    const vacancies = await client.listVacancies({ status: 2, internal: false });
    expect(vacancies).toHaveLength(1);
    expect(vacancies[0]).toMatchObject({ idVacancy: 1234567, job: "Vendedor(a)", status: 2 });
    expect(calls[0]!.url).toBe(PANDAPE_TOKEN_URL);
    const body = String(calls[0]!.init?.body);
    expect(body).toContain("grant_type=client_credentials");
    expect(body).toContain("scope=PandapeApi");
    expect(calls[1]!.url).toBe("https://api.pandape.com.br/v1/Vacancy/List?vacancyStatus=2&isInternalRecruitment=false");
    expect((calls[1]!.init?.headers as Record<string, string>).authorization).toBe("Bearer token-1");
  });

  it("lists folders, refreshing the token once on 401 and waiting out 429", async () => {
    const { client } = setup([
      token,
      () => new Response("", { status: 401 }),
      () => json({ access_token: "token-2" }),
      () => new Response("", { status: 429, headers: { "retry-after": "1" } }),
      () => json([{ idVacancyFolder: 1, name: " Inscritos ", sort: 1 }, { idVacancyFolder: 2, name: "", sort: 2 }]),
    ]);
    expect(await client.listFolders(1234567)).toEqual([{ idVacancyFolder: 1, name: "Inscritos", sort: 1 }]);
  });

  it("maps failures to codes", async () => {
    await expect(setup([() => new Response("", { status: 400 })]).client.listVacancies()).rejects.toMatchObject({ code: "invalidCredentials" });
    await expect(setup([token, () => new Response("", { status: 403 })]).client.listVacancies()).rejects.toMatchObject({ code: "forbidden" });
    await expect(setup([token, () => json({ not: "a list" })]).client.listVacancies()).rejects.toBeInstanceOf(PandapeApiError);
    await expect(
      setup([token, () => new Response("", { status: 503 }), () => new Response("", { status: 503 }), () => new Response("", { status: 503 })]).client.listVacancies(),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
});
