// Contrato da porta de cruzamento (issue #841): todo caminho que grava reserva fora do app está registrado em
// portaCaminhos.json com o tratamento de PORTA_CRUZAMENTO. Caminho novo (ou chamada a mais) sem entrada falha; entrada
// que não existe mais também. As RPCs vigiadas são as do teste SQL 53 (escritoras + chamadoras), lidas do próprio arquivo.
// O frontend é conferido pelo Vitest (frontend/src/services/__tests__/portaNoApp.test.js) com o mesmo JSON.
import { assertEquals } from "jsr:@std/assert";

const RAIZ = new URL("../../../", import.meta.url);
const registro = JSON.parse(await Deno.readTextFile(new URL("supabase/functions/_shared/portaCaminhos.json", RAIZ))) as {
  tratamentos: string[];
  rpcs: string[];
  caminhos: { arquivo: string; chamada: string; vezes: number; tratamento: string }[];
};

const sql = await Deno.readTextFile(new URL("database/tests/53-porta-de-cruzamento.sql", RAIZ));
const entre = (a: string, b: string) => [...(sql.split(a)[1]?.split(b)[0] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
const rpcsDoBanco = [...entre("-- ESCRITORAS-INICIO", "-- ESCRITORAS-FIM"), ...entre("-- CHAMADORAS-INICIO", "-- CHAMADORAS-FIM")].sort();

Deno.test("contrato: as RPCs vigiadas são as do teste SQL", () => {
  assertEquals(rpcsDoBanco.length > 10, true);
  assertEquals([...registro.rpcs].sort(), rpcsDoBanco);
});

const nomes = rpcsDoBanco.join("|");
const literal = new RegExp(`["'\`](${nomes})["'\`]`, "g");
const sqlCru = new RegExp(`\\b(${nomes})\\s*\\(|\\b(insert\\s+into|update)\\s+(public\\.)?(reservations|reservation_passengers)\\b`, "gi");
const direto = /from\(\s*["'`](reservations|reservation_passengers)["'`]\s*\)\s*\.\s*(insert|update|upsert|delete)\b/g;

async function* arquivos(dir: URL, rel: string): AsyncGenerator<[string, URL]> {
  for await (const e of Deno.readDir(dir)) {
    if (e.name === "node_modules" || e.name.startsWith(".") && e.name !== ".claude") continue;
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) yield* arquivos(u, `${rel}${e.name}/`);
    else yield [`${rel}${e.name}`, u];
  }
}

async function caminhosEncontrados(raizes: string[]): Promise<Record<string, number>> {
  const achados: Record<string, number> = {};
  const conta = (k: string) => (achados[k] = (achados[k] ?? 0) + 1);
  for (const r of raizes) {
    try {
      await Deno.stat(new URL(r, RAIZ));
    } catch {
      continue;
    }
    for await (const [rel, u] of arquivos(new URL(r, RAIZ), r)) {
      if (/\.test\.|_e2e\//.test(rel)) continue;
      const codigo = /\.(ts|tsx|js|jsx|mjs)$/.test(rel), texto = /\.(md|sql|sh)$/.test(rel);
      if (!codigo && !texto) continue;
      const t = await Deno.readTextFile(u);
      if (codigo) {
        for (const m of t.matchAll(literal)) conta(`${rel}|${m[1]}`);
        for (const m of t.matchAll(direto)) conta(`${rel}|from(${m[1]}).${m[2]}`);
      } else {
        for (const m of t.matchAll(sqlCru)) conta(`${rel}|${m[1] ?? `${m[2].toLowerCase()} ${m[4]}`}`);
      }
    }
  }
  return achados;
}

Deno.test("contrato: todo caminho de gravação fora do app está em portaCaminhos.json", async () => {
  const achados = await caminhosEncontrados(["supabase/functions/", "scripts/", ".claude/skills/"]);
  const esperados = Object.fromEntries(
    registro.caminhos.filter((c) => !c.arquivo.startsWith("frontend/")).map((c) => [`${c.arquivo}|${c.chamada}`, c.vezes]),
  );
  assertEquals(achados, esperados, "caminho novo grava reserva: registre em portaCaminhos.json com o tratamento de PORTA_CRUZAMENTO");
});

Deno.test("contrato: todo caminho tem um tratamento conhecido", () => {
  for (const c of registro.caminhos) assertEquals(registro.tratamentos.includes(c.tratamento), true, `${c.arquivo} ${c.chamada}: ${c.tratamento}`);
});
