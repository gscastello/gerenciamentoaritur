// Passo 4.8 (#841): memória administrativa pela conversa. Banco: database/207 e teste SQL 26. Aqui o lado TypeScript:
// validação antes de propor, cartão estruturado, mensagens de erro, rotas e papéis, e o isolamento (o atendente não lê a memória).
import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert";
import { type Acao, descreverAcao, FERRAMENTAS_DO_ASSISTENTE, validarMemoria } from "./assistentePuro.ts";
import { autorizar, ferramentasPermitidas } from "./autorizacaoPura.ts";
import { codigoParaTexto, resumoEstruturado } from "./propostaPura.ts";
import { motorDoTipo, ROTAS, ROTAS_DE_EXECUCAO, rotear } from "./roteador.ts";

const AGORA = new Date("2026-12-22T12:00:00Z");
const ID = "0b8b204c-1111-4222-8333-444455556666";
const ok = { conteudo: "responder sempre com frases curtas e simpaticas", categoria: "preferencia_atendimento" };

Deno.test("validarMemoria: vira a ação, com validade em dias e escopo; o servidor confere de novo", () => {
  const r = validarMemoria({ ...ok, relevancia: 4, validade_dias: 10 }, "atendente", AGORA);
  assert(r.ok);
  if (r.ok) {
    assertEquals(r.acao.escopo, "pessoal");
    assertEquals(r.acao.relevancia, 4);
    assertEquals(r.acao.expira_em, "2027-01-01T12:00:00.000Z");
  }
  const g = validarMemoria({ ...ok, escopo: "global" }, "admin", AGORA);
  assert(g.ok && g.acao.escopo === "global" && g.acao.expira_em === null);
});

Deno.test("validarMemoria: telefone, tempo sem validade, categoria, tamanho, papel e limites recusados", () => {
  const erro = (a: Record<string, unknown>, papel = "atendente") => {
    const r = validarMemoria(a, papel, AGORA);
    return r.ok ? null : r.erro;
  };
  assertStringIncludes(erro({ ...ok, conteudo: "ligar para 98987654321 antes de sair" }) ?? "", "telefone");
  assertStringIncludes(erro({ ...ok, conteudo: "amanha avisar a equipe sobre o ponto novo" }) ?? "", "temporário");
  assertEquals(validarMemoria({ ...ok, conteudo: "amanha avisar a equipe sobre o ponto novo", validade_dias: 3 }, "atendente", AGORA).ok, true);
  assertStringIncludes(erro({ ...ok, categoria: "banana" }) ?? "", "Categoria");
  assertStringIncludes(erro({ ...ok, conteudo: "curto" }) ?? "", "10 a 800");
  assertStringIncludes(erro({ ...ok, validade_dias: 91 }) ?? "", "1 a 90");
  assertStringIncludes(erro({ ...ok, relevancia: 9 }) ?? "", "1 a 5");
  assertStringIncludes(erro({ ...ok, escopo: "global" }) ?? "", "admin");
  assertStringIncludes(erro({ conteudo: "o preco da passagem para Pirapemas mudou", categoria: "linguagem" }) ?? "", "só o admin");
  assertEquals(validarMemoria({ conteudo: "o preco da passagem para Pirapemas mudou", categoria: "linguagem" }, "admin", AGORA).ok, true);
  for (const papel of ["financeiro", "motorista", ""]) assertStringIncludes(erro(ok, papel) ?? "", "papel");
});

Deno.test("cartão: salvar, corrigir (Atual/Novo) e remover, sem telefone e em uma linha por campo", () => {
  const salvar: Acao = { id: "1", tipo: "memoria_salvar", conteudo: "o cliente chama o terminal de rodoviaria velha", categoria: "linguagem", escopo: "global", relevancia: 3, expira_em: "2027-01-01T12:00:00.000Z" };
  const s = resumoEstruturado(salvar);
  assertStringIncludes(s, "Memória: Jeito de falar");
  assertStringIncludes(s, "Valerá para: toda a administração");
  assertStringIncludes(s, "Campo: Texto\nNovo: o cliente chama o terminal de rodoviaria velha");
  assertStringIncludes(s, "Campo: Vale até\nNovo: 01/01");
  const corrigir: Acao = { id: "2", tipo: "memoria_corrigir", memoria_id: ID, conteudo: "frases curtas, simpaticas e diretas", categoria: "preferencia_atendimento", escopo: "pessoal", relevancia: 3, expira_em: null, anterior: "frases curtas e simpaticas", versao: "2026-12-22T12:00:00.123456+00:00" };
  const c = resumoEstruturado(corrigir);
  assertStringIncludes(c, "Código: 0b8b204c");
  assertStringIncludes(c, "Campo: Texto\nAtual: frases curtas e simpaticas\nNovo: frases curtas, simpaticas e diretas");
  const remover: Acao = { id: "3", tipo: "memoria_remover", memoria_id: ID, categoria: "linguagem", anterior: "x".repeat(100), versao: "2026-12-22T12:00:00+00:00" };
  const r = resumoEstruturado(remover);
  assertStringIncludes(r, "Novo: será esquecido (o texto é apagado)");
  assert(!r.includes("x".repeat(41)), "o cartão de remoção não repete o texto inteiro (ele fica gravado na proposta)");
  assertStringIncludes(descreverAcao(salvar), "Guardar na memória (global)");
  assertStringIncludes(descreverAcao(corrigir), "Corrigir a memória");
  assertStringIncludes(descreverAcao(remover), "Esquecer a memória");
});

Deno.test("erros em português: um texto próprio para cada código da memória, nunca o genérico", () => {
  const generico = codigoParaTexto("FALHOU");
  for (const c of [
    "CONTEUDO_INVALIDO", "CATEGORIA_INVALIDA", "DADOS_PESSOAIS", "VALIDADE_INVALIDA", "TEMPORARIA_SEM_VALIDADE", "MEMORIA_NAO_ENCONTRADA",
    "MEMORIA_MUDOU", "MEMORIA_GLOBAL_SO_ADMIN", "MEMORIA_CRITICA_SO_ADMIN", "LIMITE_DE_MEMORIAS", "PARAMETRO_INVALIDO", "SEM_IDENTIDADE",
  ]) assert(codigoParaTexto(c) !== generico && codigoParaTexto(c).length > 10, c);
});

Deno.test("rotas: consultar_memoria só lê; guardar, corrigir e remover são propostas do motor Assistente", () => {
  const consulta = rotear("consultar_memoria");
  assert(consulta.ok && consulta.rota.natureza === "consulta" && consulta.rota.motor === "assistente");
  for (const t of ["memoria_salvar", "memoria_corrigir", "memoria_remover"] as const) {
    const r = rotear(`propor_${t}`);
    assert(r.ok && r.rota.natureza === "preparacao" && r.rota.tipo === t, t);
    assertEquals(ROTAS_DE_EXECUCAO[t].natureza, "execucao");
    assertEquals(motorDoTipo(t), "assistente");
    assertFalse(autorizar("admin", t, { servidor: false }).ok, "execução nunca é ferramenta");
  }
  for (const n of ["consultar_memoria", "propor_memoria_salvar", "propor_memoria_corrigir", "propor_memoria_remover"]) {
    assert(n in ROTAS && FERRAMENTAS_DO_ASSISTENTE.some((f) => f.name === n), n);
  }
});

Deno.test("papéis: admin e atendente usam a memória; financeiro e motorista não consultam nem propõem", () => {
  const nomes = (p: string, servidor = false) => ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE, p, { servidor }).map((f) => f.name);
  for (const servidor of [false, true]) {
    for (const papel of ["admin", "atendente"]) {
      const n = nomes(papel, servidor);
      for (const f of ["consultar_memoria", "propor_memoria_salvar", "propor_memoria_corrigir", "propor_memoria_remover"]) assert(n.includes(f), `${papel}/${f}`);
    }
    for (const papel of ["financeiro", "motorista", ""]) assertEquals(nomes(papel, servidor).filter((x) => x.includes("memoria")), [], papel);
  }
});

Deno.test("isolamento: só o Assistente fala com a memória; o atendente do WhatsApp e o leitor do Agendado nunca a leem", async () => {
  const raiz = new URL("../", import.meta.url);
  const permitidos = new Set(["_shared/assistente.ts", "_shared/memoriaPura.ts", "_shared/assistentePuro.ts", "_shared/propostaPura.ts"]);
  const achados: string[] = [];
  async function varrer(dir: URL, prefixo: string) {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory) {
        if (e.name !== "node_modules") await varrer(new URL(`${e.name}/`, dir), `${prefixo}${e.name}/`);
      } else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
        const src = await Deno.readTextFile(new URL(e.name, dir));
        if (/arion_memoria|rpc_memoria_|memoriaPura/.test(src) && !permitidos.has(`${prefixo}${e.name}`)) achados.push(`${prefixo}${e.name}`);
      }
    }
  }
  await varrer(raiz, "");
  assertEquals(achados, []);
});
