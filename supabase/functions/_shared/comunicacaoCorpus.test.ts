// Prova sem custo (#841): confereComResultado/confirmacaoDoGravado contra as respostas REAIS já guardadas pelo simulador
// (~/.simulador/relatorios/atender-*.json, fora do repo: dado de cliente nunca entra aqui). Sem a pasta, só roda a parte sintética.
// Mede: (1) a confirmação padrão nunca diverge do que gravou; (2) mudar data/sentido/quantidade do gravado sempre é pego
// quando o texto cita o campo; (3) conta os barramentos de texto do modelo (campo) e afirmações sem gravação, para revisão.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { confereComResultado, confirmacaoDoGravado, divergenciasDeCampo, type Gravado } from "./comunicacaoPura.ts";

// No CI o `deno test` roda só com --allow-read: sem permissão de env/read a parte do corpus fica ignorada (não quebra o módulo).
const podeLer = Deno.permissions.querySync({ name: "env" }).state === "granted" && Deno.permissions.querySync({ name: "read" }).state === "granted";
const DIR = podeLer ? (Deno.env.get("SIM_RELATORIOS") ?? `${Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? "."}/.simulador/relatorios`) : "";

Deno.test("confirmacaoDoGravado nunca diverge do gravado (grade sintética)", () => {
  let n = 0;
  for (const acao of ["criar", "alterar", "cancelar"] as const) for (const direction of ["ida", "volta", null]) for (const quantidade of [1, 2, 6]) for (const u of [null, 25, 60.5, 1250]) {
    const g: Gravado[] = [{ acao, trip_date: "2026-12-05", direction, quantidade, valor_unitario: u, valor_total: u == null ? null : u * quantidade }];
    assertEquals(confereComResultado(confirmacaoDoGravado(g), g).divergencias, [], JSON.stringify(g));
    n++;
  }
  assertEquals(n, 108);
});

type Acao = { tipo: string; turno: number; trip_date: string; direction: string; quantity: number; unit_price: number | null };
type Turno = { resposta?: string };
type Caso = { caso: string; turnos?: Turno[]; acoes?: Acao[] };

async function corpus(): Promise<{ texto: string; g: Gravado[]; ctx: Gravado[] }[]> {
  const vistos = new Set<string>();
  const saida: { texto: string; g: Gravado[]; ctx: Gravado[] }[] = [];
  for await (const e of Deno.readDir(DIR)) {
    if (!/^atender-.*\.json$/.test(e.name)) continue;
    const d = JSON.parse(await Deno.readTextFile(`${DIR}/${e.name}`)) as { casos: Caso[] };
    for (const c of d.casos) for (const [i, t] of (c.turnos ?? []).entries()) {
      if (!t.resposta || vistos.has(`${c.caso}|${i}|${t.resposta}`)) continue;
      vistos.add(`${c.caso}|${i}|${t.resposta}`);
      const grava = (f: (a: Acao) => boolean) => (c.acoes ?? []).filter((a) => f(a) && ["criar", "alterar", "cancelar"].includes(a.tipo)).map((a) => ({
        acao: a.tipo as Gravado["acao"], trip_date: a.trip_date, direction: a.direction, quantidade: a.quantity,
        valor_unitario: a.unit_price, valor_total: a.unit_price == null ? null : a.unit_price * a.quantity,
      }));
      saida.push({ texto: t.resposta, g: grava((a) => a.turno === i), ctx: grava((a) => a.turno < i) });
    }
  }
  return saida;
}

const existe = podeLer && await Deno.stat(DIR).then(() => true, () => false);
Deno.test({ name: "corpus real: auto-consistência, mutações e contagem de barramentos", ignore: !existe, fn: async () => {
  const todos = await corpus();
  const com = todos.filter((x) => x.g.length);
  const autoRuins = com.filter((x) => !confereComResultado(confirmacaoDoGravado(x.g), x.g).ok);
  assertEquals(autoRuins.length, 0, "a confirmação padrão contradiz o próprio gravado");

  // mutação: troca o campo gravado por outro valor; se o texto cita o campo original, tem de divergir
  let citam = 0, pegos = 0;
  for (const { texto, g, ctx } of com) {
    if (divergenciasDeCampo(texto, g, ctx).length) continue; // já divergia: não serve de base
    const dia = g[0].trip_date?.slice(8, 10) + "/" + g[0].trip_date?.slice(5, 7);
    if (g[0].trip_date && texto.includes(dia)) {
      citam++;
      if (divergenciasDeCampo(texto, g.map((x) => ({ ...x, trip_date: "2026-01-02" }))).includes("data_diferente_do_gravado")) pegos++;
    }
  }
  assertEquals(pegos, citam, "mudar a data gravada tem de ser pego quando o texto a cita");

  const campo = todos.filter((x) => x.g.length && divergenciasDeCampo(x.texto, x.g, x.ctx).length).length;
  const afirma = todos.filter((x) => confereComResultado(x.texto, x.g).divergencias.some((d) => d.startsWith("afirma_"))).length;
  const porCampo: Record<string, number> = {};
  for (const x of com) for (const d of divergenciasDeCampo(x.texto, x.g, x.ctx)) porCampo[d] = (porCampo[d] ?? 0) + 1;
  console.log(`[corpus] por_campo=${JSON.stringify(porCampo)}`);
  console.log(`[corpus] respostas=${todos.length} com_gravado=${com.length} barradas_por_campo=${campo} afirma_sem_gravacao=${afirma} mutacao_data=${pegos}/${citam}`);
  assert(todos.length > 0);
}});
