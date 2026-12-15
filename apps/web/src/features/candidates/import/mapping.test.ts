import { describe, expect, it } from "vitest";

import { autoMapColumns } from "./mapping";

describe("autoMapColumns", () => {
  it("maps Portuguese headers, accents ignored", () => {
    expect(
      autoMapColumns(["Nome", "Sobrenome", "E-mail", "Celular", "Cidade", "Endereço", "Cargo"]),
    ).toEqual({ firstName: 0, lastName: 1, email: 2, phone: 3, location: 4, headline: 6 });
  });

  it("treats a lone name column as the full name", () => {
    expect(autoMapColumns(["Nome", "Email"])).toEqual({ fullName: 0, email: 1 });
    expect(autoMapColumns(["Full name", "Email"])).toEqual({ fullName: 0, email: 1 });
  });
});
