// Contrato da porta de cruzamento (issue #841), lado do app: toda chamada do frontend que grava reserva (RPC vigiada ou
// `from("reservations").update/insert/upsert/delete` direto, como o updateDetails) está em
// supabase/functions/_shared/portaCaminhos.json com o tratamento de PORTA_CRUZAMENTO. Chamada nova sem entrada falha.
// O resto do repositório é conferido pelo Deno (portaContrato.test.ts) com o mesmo JSON.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = path.resolve(__dirname, "../../../..");
const registro = JSON.parse(fs.readFileSync(path.join(RAIZ, "supabase/functions/_shared/portaCaminhos.json"), "utf8"));

function arquivos(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : arquivos(p);
    return /\.(js|jsx)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) ? [p] : [];
  });
}

describe("porta de cruzamento: caminhos do app", () => {
  it("toda gravação de reserva do frontend está registrada", () => {
    const literal = new RegExp(`["'\`](${registro.rpcs.join("|")})["'\`]`, "g");
    const direto = /from\(\s*["'`](reservations|reservation_passengers)["'`]\s*\)\s*\.\s*(insert|update|upsert|delete)\b/g;
    const achados = {};
    const conta = (k) => {
      achados[k] = (achados[k] ?? 0) + 1;
    };
    for (const f of arquivos(path.join(RAIZ, "frontend/src"))) {
      const rel = path.relative(RAIZ, f).split(path.sep).join("/");
      const t = fs.readFileSync(f, "utf8");
      for (const m of t.matchAll(literal)) conta(`${rel}|${m[1]}`);
      for (const m of t.matchAll(direto)) conta(`${rel}|from(${m[1]}).${m[2]}`);
    }
    const esperados = Object.fromEntries(
      registro.caminhos
        .filter((c) => c.arquivo.startsWith("frontend/"))
        .map((c) => [`${c.arquivo}|${c.chamada}`, c.vezes]),
    );
    expect(achados).toEqual(esperados);
  });

  it("o update direto do app (updateDetails) continua vigiado", () => {
    expect(
      registro.caminhos.some(
        (c) =>
          c.arquivo === "frontend/src/services/reservationsService.js" &&
          c.chamada === "from(reservations).update",
      ),
    ).toBe(true);
  });
});
