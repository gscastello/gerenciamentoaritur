import { assert, assertEquals } from "jsr:@std/assert";
import { FERRAMENTAS_DO_ASSISTENTE } from "./assistentePuro.ts";
import { autorizar, ferramentasPermitidas, PAPEIS_DA_FERRAMENTA, PAPEIS_POR_TIPO } from "./autorizacaoPura.ts";
import { ROTAS } from "./roteador.ts";

const PAPEIS = ["admin", "atendente", "financeiro", "motorista"];

/** Lê a definição MAIS NOVA de fn_assistente_pode nos .sql e devolve tipo -> papéis que o banco aceita. */
async function matrizDoBanco(): Promise<Record<string, string[]>> {
  const dir = new URL("../../../database/", import.meta.url);
  const arquivos: string[] = [];
  for await (const e of Deno.readDir(dir)) if (/^\d+-.*\.sql$/.test(e.name)) arquivos.push(e.name);
  arquivos.sort((a, b) => parseInt(a) - parseInt(b));
  let corpo = "";
  for (const nome of arquivos) {
    const sql = await Deno.readTextFile(new URL(nome, dir));
    const m = sql.match(/create or replace function public\.fn_assistente_pode[\s\S]*?\$\$([\s\S]*?)\$\$/i);
    if (m) corpo = m[1];
  }
  assert(corpo, "definição de fn_assistente_pode não encontrada");
  const lista = (s: string) => [...s.matchAll(/'(\w+)'/g)].map((x) => x[1]);
  const matriz: Record<string, string[]> = {};
  for (const m of corpo.matchAll(/when p_tipo (?:in \(([^)]*)\)|= '(\w+)')\s*then p_papel (?:in \(([^)]*)\)|= '(\w+)')/g)) {
    const tipos = m[1] ? lista(m[1]) : [m[2]];
    const papeis = m[3] ? lista(m[3]) : [m[4]];
    for (const t of tipos) matriz[t] = papeis;
  }
  return matriz;
}

Deno.test("DERIVA: a matriz do TS é a mesma de fn_assistente_pode no banco", async () => {
  const banco = await matrizDoBanco();
  assertEquals(Object.keys(banco).sort(), Object.keys(PAPEIS_POR_TIPO).sort());
  for (const [tipo, papeis] of Object.entries(PAPEIS_POR_TIPO)) assertEquals([...papeis].sort(), [...banco[tipo]].sort(), tipo);
});

Deno.test("toda ferramenta roteada tem papéis definidos (propor_* pelo tipo, o resto na tabela)", () => {
  for (const [nome, r] of Object.entries(ROTAS)) assert(r.tipo ? r.tipo in PAPEIS_POR_TIPO : nome in PAPEIS_DA_FERRAMENTA, nome);
});

Deno.test("financeiro e motorista não recebem nenhuma ferramenta de escrita (propor_*)", () => {
  for (const papel of ["financeiro", "motorista", ""]) {
    for (const servidor of [false, true]) {
      const nomes = ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE, papel, { servidor }).map((f) => f.name);
      assertEquals(nomes.filter((n) => n.startsWith("propor_")), [], `${papel}/${servidor}`);
      assertEquals(autorizar(papel, "propor_reserva", { servidor }).ok, false);
    }
  }
});

Deno.test("atendente propõe; admin vê tudo; atendente não lê conversa nem financeiro", () => {
  const nomes = (p: string) => ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE, p, { servidor: false }).map((f) => f.name);
  assert(nomes("atendente").includes("propor_reserva") && !nomes("atendente").includes("ler_conversa") && !nomes("atendente").includes("financeiro"));
  assertEquals(nomes("admin").length, FERRAMENTAS_DO_ASSISTENTE.length);
  assert(nomes("financeiro").includes("financeiro"));
});

Deno.test("voz (servidor): financeiro sem buscar_cliente nem ler_conversa; no web a RLS cobre buscar_cliente", () => {
  assertEquals(autorizar("financeiro", "buscar_cliente", { servidor: true }).ok, false);
  assertEquals(autorizar("financeiro", "ler_conversa", { servidor: true }).ok, false);
  assertEquals(autorizar("financeiro", "buscar_cliente", { servidor: false }).ok, true);
  assertEquals(autorizar("atendente", "buscar_cliente", { servidor: true }).ok, true);
});

Deno.test("desconhecida e consultas do Arion", () => {
  assertEquals(autorizar("admin", "nao_existe", { servidor: false }).ok, false);
  assertEquals(autorizar("admin", "rpc_arion_painel", { servidor: false }).ok, true);
  assertEquals(autorizar("atendente", "rpc_arion_painel", { servidor: false }).ok, false);
});
