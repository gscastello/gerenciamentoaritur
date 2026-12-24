import { assert, assertEquals } from "jsr:@std/assert";
import { FERRAMENTAS_DO_ASSISTENTE } from "./assistentePuro.ts";
import { motorDoTipo, ROTAS, ROTAS_DE_EXECUCAO, rotasUsadas, rotear } from "./roteador.ts";

Deno.test("toda ferramenta declarada ao modelo tem rota", () => {
  for (const f of FERRAMENTAS_DO_ASSISTENTE) assert(rotear(f.name).ok, `sem rota: ${f.name}`);
});

Deno.test("toda rota de ferramenta com nome propor_* é preparação e aponta para uma rota de execução do mesmo motor", () => {
  for (const [nome, r] of Object.entries(ROTAS)) {
    if (!nome.startsWith("propor_")) continue;
    assertEquals(r.natureza, "preparacao", nome);
    if (nome === "propor_retomar_operacao") continue; // o tipo vem da proposta que falhou; o banco confere o papel por ele
    assert(r.tipo, nome);
    assertEquals(ROTAS_DE_EXECUCAO[r.tipo].motor, r.motor, nome);
  }
});

Deno.test("nenhuma ferramenta tem natureza execucao: gravar só pelo executor, por proposta", () => {
  for (const [nome, r] of Object.entries(ROTAS)) assert(r.natureza !== "execucao", `${nome} executa fora de proposta`);
  for (const r of Object.values(ROTAS_DE_EXECUCAO)) assertEquals(r.natureza, "execucao");
});

Deno.test("ferramenta desconhecida (inclusive nome de Object.prototype)", () => {
  for (const n of ["nao_existe", "toString", "__proto__", ""]) {
    const r = rotear(n);
    assert(!r.ok && r.codigo === "FERRAMENTA_DESCONHECIDA", n);
  }
});

Deno.test("ensinar vira proposta do Arion; o resto do Assistente", () => {
  assertEquals(motorDoTipo("ensinar"), "arion");
  assertEquals(motorDoTipo("ensinar_lugar"), "arion");
  assertEquals(motorDoTipo("criar"), "assistente");
  const l = rotear("propor_licao");
  assert(l.ok && l.rota.motor === "arion");
});

Deno.test("consultas do Arion expostas à equipe estão na tabela", () => {
  for (const n of ["rpc_arion_painel", "rpc_arion_qualidade", "bot_correcoes"]) {
    const r = rotear(n);
    assert(r.ok && r.rota.motor === "arion" && r.rota.natureza === "consulta", n);
  }
});

Deno.test("executarFerramenta passa por rotear e autorizar antes do switch, e todo case tem rota", async () => {
  const src = (await Deno.readTextFile(new URL("./assistente.ts", import.meta.url))).replaceAll("\r\n", "\n"); // CRLF no Windows
  const corpo = src.slice(src.indexOf("async function executarFerramenta"));
  const antesDoSwitch = corpo.slice(0, corpo.indexOf("switch (nome)"));
  assert(antesDoSwitch.includes("rotear(nome)") && antesDoSwitch.includes("autorizar("), "falta rotear/autorizar antes do switch");
  const fim = corpo.indexOf("\n}\n");
  for (const m of corpo.slice(0, fim).matchAll(/case "([a-z_]+)":/g)) assert(rotear(m[1]).ok, `case sem rota: ${m[1]}`);
});

Deno.test("rotasUsadas: distintas, desconhecida ignorada, ordem estável (consulta antes de preparação)", () => {
  assertEquals(rotasUsadas([]), []);
  assertEquals(rotasUsadas(["nao_existe", "toString"]), []);
  assertEquals(rotasUsadas(["propor_reserva", "vagas", "pendencias", "propor_mudanca"]), [
    { motor: "assistente", natureza: "consulta" },
    { motor: "assistente", natureza: "preparacao" },
  ]);
  assertEquals(rotasUsadas(["rpc_arion_painel"]), [{ motor: "arion", natureza: "consulta" }]);
  assertEquals(rotasUsadas(["propor_licao", "vagas", "rpc_arion_qualidade"]), [
    { motor: "assistente", natureza: "consulta" },
    { motor: "arion", natureza: "consulta" },
    { motor: "arion", natureza: "preparacao" },
  ]);
});
