import { assert, assertEquals } from "jsr:@std/assert";
import {
  avaliarMemoria,
  CATEGORIAS_MEMORIA,
  conferirMemoria,
  LIMITES,
  MENSAGEM_MEMORIA,
  RE_DIGITOS,
  RE_TEMPO,
} from "./memoriaPura.ts";

const DB = new URL("../../../database/", import.meta.url);
const AGORA = new Date("2026-12-22T12:00:00Z");
const EM_10_DIAS = new Date(AGORA.getTime() + 10 * 86_400_000);

async function corpoMaisNovo(nome: string): Promise<string> {
  const arquivos: string[] = [];
  for await (const e of Deno.readDir(DB)) if (/^\d+-.*\.sql$/.test(e.name)) arquivos.push(e.name);
  arquivos.sort((a, b) => parseInt(a) - parseInt(b));
  let corpo = "";
  for (const arq of arquivos) {
    const sql = await Deno.readTextFile(new URL(arq, DB));
    const m = sql.match(new RegExp(`create or replace function public\\.${nome}\\b[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, "i"));
    if (m) corpo = m[1];
  }
  assert(corpo, `definição de ${nome} não encontrada`);
  return corpo;
}

Deno.test("DERIVA: expressões, categorias e limites do TS são os de fn_memoria_conferir e da tabela no banco", async () => {
  const corpo = await corpoMaisNovo("fn_memoria_conferir");
  assertEquals(corpo.match(/v_re_digitos constant text := '([^']*)';/)?.[1], RE_DIGITOS);
  assertEquals(corpo.match(/v_re_tempo constant text := '([^']*)';/)?.[1], RE_TEMPO);
  const cats = corpo.match(/p_categoria not in \(([^)]*)\)/);
  assert(cats, "categorias não encontradas no SQL");
  assertEquals([...cats[1].matchAll(/'(\w+)'/g)].map((m) => m[1]), [...CATEGORIAS_MEMORIA]);
  assert(corpo.includes(`not between ${LIMITES.minLetras} and ${LIMITES.maxLetras}`));
  assert(corpo.includes(`interval '${LIMITES.validadeMaxDias} days'`));
  const sql = await Deno.readTextFile(new URL("206-memoria-administrativa.sql", DB));
  const tabela = sql.match(/categoria\s+text not null check \(categoria in \(([^)]*)\)/);
  assert(tabela, "check de categoria da tabela não encontrado");
  assertEquals([...tabela[1].matchAll(/'(\w+)'/g)].map((m) => m[1]), [...CATEGORIAS_MEMORIA]);
  assert(sql.includes(`then ${LIMITES.globais} else ${LIMITES.porPessoa} end`), "limites por pessoa e globais");
  for (const [codigo, msg] of Object.entries(MENSAGEM_MEMORIA)) assert((await corpoMaisNovo("fn_memoria_mensagem")).includes(`when '${codigo}' then '${msg}'`), codigo);
});

Deno.test("DERIVA: os casos do teste SQL 25 dão o mesmo resultado no TS", async () => {
  const sql = await Deno.readTextFile(new URL("tests/25-memoria-administrativa.sql", DB));
  const bloco = sql.match(/-- CASOS-INICIO[\s\S]*?:= '([\s\S]*?)'::jsonb;\s*-- CASOS-FIM/);
  assert(bloco, "tabela de casos não encontrada no teste SQL");
  const casos: [string, string, boolean, string][] = JSON.parse(bloco[1]);
  assert(casos.length >= 15);
  for (const [cat, texto, comValidade, esperado] of casos) {
    assertEquals(conferirMemoria(texto, cat, comValidade ? EM_10_DIAS : null, AGORA) ?? "ok", esperado, `${cat}: ${texto}`);
  }
});

Deno.test("privacidade: telefone, CPF e 8+ dígitos recusados; nome de passageiro e números pequenos passam", () => {
  for (const t of ["ligar para 98987654321 antes", "ligar para (98) 98765-4321 antes", "cpf 123.456.789-01 do cliente", "documento 12345678 do cliente"]) {
    assertEquals(conferirMemoria(t, "instrucao_cliente", null, AGORA), "DADOS_PESSOAIS", t);
  }
  for (const t of ["a Maria Souza prefere sentar na janela", "o grupo tem 12 pessoas e 3 criancas", "viaja em 2026 com 7 bagagens"]) {
    assertEquals(conferirMemoria(t, "instrucao_cliente", null, AGORA), null, t);
  }
});

Deno.test("temporariedade: tempo relativo exige validade futura de até 90 dias; com validade vira nota", () => {
  const t = "amanhã avisar a equipe sobre o ponto novo";
  assertEquals(conferirMemoria(t, "linguagem", null, AGORA), "TEMPORARIA_SEM_VALIDADE");
  assertEquals(conferirMemoria("Esta Semana o ponto muda de lugar", "linguagem", null, AGORA), "TEMPORARIA_SEM_VALIDADE");
  assertEquals(conferirMemoria(t, "linguagem", EM_10_DIAS, AGORA), null);
  assertEquals(conferirMemoria(t, "linguagem", new Date(AGORA.getTime() - 1000), AGORA), "VALIDADE_INVALIDA");
  assertEquals(conferirMemoria(t, "linguagem", new Date(AGORA.getTime() + 91 * 86_400_000), AGORA), "VALIDADE_INVALIDA");
  assertEquals(conferirMemoria("o cliente fala hojeano para brincar", "linguagem", null, AGORA), null);
});

Deno.test("tamanho e categoria", () => {
  assertEquals(conferirMemoria("curto", "linguagem", null, AGORA), "CONTEUDO_INVALIDO");
  assertEquals(conferirMemoria("a".repeat(801), "linguagem", null, AGORA), "CONTEUDO_INVALIDO");
  assertEquals(conferirMemoria("a".repeat(800), "linguagem", null, AGORA), null);
  assertEquals(conferirMemoria("texto longo o bastante", "banana", null, AGORA), "CATEGORIA_INVALIDA");
  assertEquals(CATEGORIAS_MEMORIA.length, 9);
});

Deno.test("risco: crítico só admin e nasce em revisão; baixo nasce ativa; relevância crítica limitada a 3", () => {
  const preco = { conteudo: "o preco da passagem para Pirapemas mudou", categoria: "linguagem", relevancia: 5 };
  assertEquals(avaliarMemoria(preco, "atendente", AGORA), { ok: false, codigo: "MEMORIA_CRITICA_SO_ADMIN" });
  assertEquals(avaliarMemoria(preco, "admin", AGORA), { ok: true, risco: "critico", estado: "revisao", relevancia: 3 });
  assertEquals(avaliarMemoria({ conteudo: "responder com frases curtas e simpaticas", categoria: "preferencia_atendimento", relevancia: 5 }, "atendente", AGORA),
    { ok: true, risco: "baixo", estado: "ativa", relevancia: 5 });
  // fato e regra operacional são críticos por natureza
  assertEquals(avaliarMemoria({ conteudo: "o terminal fica perto da praca", categoria: "fato" }, "atendente", AGORA), { ok: false, codigo: "MEMORIA_CRITICA_SO_ADMIN" });
});

Deno.test("escopo e papel: global só admin; financeiro e motorista não guardam", () => {
  const e = { conteudo: "procedimento geral para avisar a equipe", categoria: "procedimento", escopo: "global" as const };
  assertEquals(avaliarMemoria(e, "atendente", AGORA), { ok: false, codigo: "MEMORIA_GLOBAL_SO_ADMIN" });
  assertEquals(avaliarMemoria(e, "admin", AGORA).ok, true);
  assertEquals(avaliarMemoria({ ...e, escopo: "pessoal" }, "financeiro", AGORA), { ok: false, codigo: "SEM_PERMISSAO" });
  assertEquals(avaliarMemoria({ ...e, escopo: "pessoal" }, "motorista", AGORA), { ok: false, codigo: "SEM_PERMISSAO" });
});
