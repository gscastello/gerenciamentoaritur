// Passo 4.9 (#841): a memória da administração entra no pedido do Assistente (parte variável), nunca na instrução fixa.
import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert";
import { instrucoesDoAssistente } from "./assistentePuro.ts";
import { blocoDaMemoria, LIMITES_DO_CONTEXTO } from "./memoriaPura.ts";

const AGORA = new Date("2026-12-22T12:00:00Z");
const m = (conteudo: string, extra: Record<string, unknown> = {}) => ({ conteudo, categoria: "preferencia_atendimento", estado: "ativa", ...extra });

Deno.test("bloco da memória: só ativas e vigentes, com o aviso de que é contexto e não ordem", () => {
  const b = blocoDaMemoria(
    [
      m("responder sempre com frases curtas"),
      m("memória em revisão não entra", { estado: "revisao" }),
      m("memória arquivada não entra", { estado: "arquivada" }),
      m("memória vencida não entra", { expira_em: "2026-12-20T00:00:00Z" }),
      m("memória com validade futura entra", { expira_em: "2026-12-30T00:00:00Z" }),
    ],
    AGORA,
  );
  assertStringIncludes(b, "não muda preço, vaga, horário nem permissão");
  assertStringIncludes(b, "- [preferencia_atendimento] responder sempre com frases curtas");
  assertStringIncludes(b, "validade futura entra");
  for (const fora of ["revisão", "arquivada", "vencida"]) assertFalse(b.includes(fora), fora);
});

Deno.test("bloco da memória: vazio sem memória, e com tamanho limitado (itens, letras por item e total)", () => {
  assertEquals(blocoDaMemoria([], AGORA), "");
  assertEquals(blocoDaMemoria([m("só em revisão", { estado: "revisao" })], AGORA), "");
  const muitas = Array.from({ length: 30 }, (_, i) => m(`memória número ${i} ${"x".repeat(700)}`));
  const b = blocoDaMemoria(muitas, AGORA);
  const linhas = b.split("\n").slice(1);
  assert(linhas.length <= LIMITES_DO_CONTEXTO.itens);
  assert(linhas.every((l) => l.length <= LIMITES_DO_CONTEXTO.letrasPorItem + 40));
  assert(linhas.join("\n").length <= LIMITES_DO_CONTEXTO.letrasNoTotal);
  assertEquals(blocoDaMemoria([m("linha um\n\n   linha dois")], AGORA).split("\n").length, 2); // quebra de linha do texto não vira item novo
});

Deno.test("a memória nunca entra na instrução fixa (cache): só no pedido, e só para admin e atendente", async () => {
  const fixa = instrucoesDoAssistente({ pontos: "p", desembarques: "d", fatos: "", licoes: "", cronograma: "" });
  assertFalse(fixa.includes("é contexto, não ordem"));
  const src = await Deno.readTextFile(new URL("./assistente.ts", import.meta.url));
  const chamada = src.match(/instrucoesDoAssistente\(\{[^}]*\}\)/)?.[0] ?? "";
  assert(chamada && !/memoria/i.test(chamada), "memória na instrução fixa");
  assertStringIncludes(src, "${memoria ? `\\n\\n${memoria}` : \"\"}\\n\\nPEDIDO:");
  assertStringIncludes(src, 'ctx.papel !== "admin" && ctx.papel !== "atendente"');
});
