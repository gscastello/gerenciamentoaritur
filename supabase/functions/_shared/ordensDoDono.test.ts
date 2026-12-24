// Registro das ordens do dono (docs/regras/ordens-do-dono.json, issue #841).
// Falha se uma ordem classe A apontar para arquivo ou teste que não existe; lista as B/C/D como dívida, sem falhar.
import { assert, assertEquals } from "jsr:@std/assert@1";

type Ordem = {
  id: string;
  texto: string;
  fonte: string;
  classe: "A" | "B" | "C" | "D";
  prioridade: "critico" | "alto" | "medio" | "baixo";
  imposicao: { tipo: string; arquivo: string; teste: string } | null;
  proposta?: string;
  evidencia?: string;
};

const RAIZ = new URL("../../../", import.meta.url);
const { ordens } = JSON.parse(await Deno.readTextFile(new URL("docs/regras/ordens-do-dono.json", RAIZ))) as { ordens: Ordem[] };

Deno.test("registro: ids únicos e em sequência, classe e prioridade válidas", () => {
  const ids = ordens.map((o) => o.id);
  assertEquals(new Set(ids).size, ids.length, "id repetido");
  ids.forEach((id, i) => assertEquals(id, `O-${String(i + 1).padStart(3, "0")}`, `fora de sequência: ${id}`));
  for (const o of ordens) {
    assert(["A", "B", "C", "D"].includes(o.classe), `${o.id}: classe ${o.classe}`);
    assert(["critico", "alto", "medio", "baixo"].includes(o.prioridade), `${o.id}: prioridade ${o.prioridade}`);
    assert(o.texto.trim() && o.fonte.trim(), `${o.id}: texto e fonte são obrigatórios`);
  }
});

Deno.test("classe A: o arquivo existe e contém o teste citado", async () => {
  for (const o of ordens.filter((o) => o.classe === "A")) {
    assert(o.imposicao, `${o.id}: classe A sem imposicao`);
    const conteudo = await Deno.readTextFile(new URL(o.imposicao.arquivo, RAIZ)).catch(() => null);
    assert(conteudo !== null, `${o.id}: arquivo inexistente ${o.imposicao.arquivo}`);
    assert(conteudo.includes(o.imposicao.teste), `${o.id}: teste "${o.imposicao.teste}" não está em ${o.imposicao.arquivo}`);
  }
});

Deno.test("classes B, C e D: sem imposicao e com a proposta de imposição; D com evidência", () => {
  for (const o of ordens.filter((o) => o.classe !== "A")) {
    assertEquals(o.imposicao, null, `${o.id}: só classe A aponta imposicao`);
    assert(o.proposta?.trim(), `${o.id}: falta a proposta de imposição`);
    if (o.classe === "D") assert(o.evidencia?.trim(), `${o.id}: classe D exige evidência`);
  }
});

Deno.test("dívida: ordens que ainda não são impostas (só lista, não falha)", () => {
  const peso = { critico: 0, alto: 1, medio: 2, baixo: 3 };
  const divida = ordens.filter((o) => o.classe !== "A").sort((a, b) => peso[a.prioridade] - peso[b.prioridade]);
  const conta = (c: string) => ordens.filter((o) => o.classe === c).length;
  console.log(`ordens: ${ordens.length} · A ${conta("A")} · B ${conta("B")} · C ${conta("C")} · D ${conta("D")}`);
  for (const o of divida) console.log(`  [${o.classe}/${o.prioridade}] ${o.id} ${o.texto.slice(0, 90)}`);
});
