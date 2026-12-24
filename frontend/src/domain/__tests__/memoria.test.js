import { describe, expect, it } from "vitest";
import {
  CATEGORIAS,
  ESTADOS,
  PEDIDO_LEMBRAR,
  aceitaPedido,
  filtrarMemorias,
  pedidoDeCorrecao,
  pedidoDeEsquecer,
  podeMexerNaMemoria,
  relevanciaEmPalavras,
  resumoDaMemoria,
  rotuloDaCategoria,
  rotuloDaOrigem,
  rotuloDoEscopo,
  rotuloDoEstado,
  textoDaMemoria,
  vigencia,
} from "../memoria.js";

const AGORA = Date.parse("2026-12-22T15:00:00Z");
const dias = (n) => new Date(AGORA + n * 864e5).toISOString();
const m = (extra = {}) => ({
  id: "1",
  conteudo: "A van para dez minutos no posto",
  categoria: "procedimento",
  estado: "ativa",
  atualizado_em: "2026-12-20T10:00:00Z",
  ...extra,
});

describe("rótulos", () => {
  it("dizem as palavras e caem num padrão para valor desconhecido", () => {
    expect(rotuloDaCategoria("regra_operacional")).toBe(CATEGORIAS.regra_operacional);
    expect(rotuloDaCategoria("x")).toBe("Outra");
    expect(rotuloDoEstado("revisao")).toBe(ESTADOS.revisao);
    expect(rotuloDoEstado("x")).toBe("Sem estado");
    expect(rotuloDaOrigem("sugestao")).toBe("Sugestão do Arion");
    expect(rotuloDaOrigem("x")).toBe("Outra");
    expect(rotuloDoEscopo("global")).toBe("Da equipe");
    expect(rotuloDoEscopo("pessoal")).toBe("Só minha");
  });
});

describe("textoDaMemoria e resumo", () => {
  it("removida nunca mostra texto", () => {
    expect(textoDaMemoria(m({ estado: "removida" }))).toBe("");
    expect(textoDaMemoria(m())).toBe("A van para dez minutos no posto");
    expect(textoDaMemoria(null)).toBe("");
    expect(resumoDaMemoria(m({ estado: "removida" }))).toBe("");
  });
  it("resume com reticências só quando passa de 60 letras", () => {
    expect(resumoDaMemoria(m({ conteudo: "a".repeat(60) }))).toBe("a".repeat(60));
    const longo = resumoDaMemoria(m({ conteudo: `${"a".repeat(70)}` }));
    expect(longo).toBe(`${"a".repeat(59)}…`);
    expect(resumoDaMemoria(m({ conteudo: "um   texto\ncom espaços" }))).toBe(
      "um texto com espaços",
    );
  });
});

describe("vigencia", () => {
  it("sem prazo, vencida, hoje e em N dias", () => {
    expect(vigencia(null, AGORA)).toBe("Sem validade");
    expect(vigencia("lixo", AGORA)).toBe("Sem validade");
    expect(vigencia(dias(-1), AGORA)).toBe("Vencida");
    expect(vigencia(new Date(AGORA).toISOString(), AGORA)).toBe("Vencida");
    expect(vigencia(new Date(AGORA + 3600e3).toISOString(), AGORA)).toBe("Expira hoje");
    expect(vigencia(dias(1), AGORA)).toBe("Expira hoje");
    expect(vigencia(dias(3), AGORA)).toBe("Expira em 3 dias");
  });
});

describe("relevanciaEmPalavras", () => {
  it("baixa, média e alta", () => {
    expect(relevanciaEmPalavras(1)).toBe("Relevância baixa");
    expect(relevanciaEmPalavras(2)).toBe("Relevância baixa");
    expect(relevanciaEmPalavras(3)).toBe("Relevância média");
    expect(relevanciaEmPalavras(4)).toBe("Relevância alta");
    expect(relevanciaEmPalavras(5)).toBe("Relevância alta");
    expect(relevanciaEmPalavras(undefined)).toBe("Relevância média");
  });
});

describe("filtrarMemorias", () => {
  const lista = [
    m({ id: "a", categoria: "fato", estado: "ativa", atualizado_em: "2026-12-01T00:00:00Z" }),
    m({ id: "b", categoria: "fato", estado: "revisao", atualizado_em: "2026-12-03T00:00:00Z" }),
    m({ id: "c", categoria: "apelido", estado: "ativa", atualizado_em: "2026-12-02T00:00:00Z" }),
  ];
  const ids = (r) => r.map((x) => x.id);
  it("sem filtro: todas, mais recentes primeiro, sem mudar a lista original", () => {
    expect(ids(filtrarMemorias(lista))).toEqual(["b", "c", "a"]);
    expect(ids(lista)).toEqual(["a", "b", "c"]);
  });
  it("por categoria e por estado", () => {
    expect(ids(filtrarMemorias(lista, { categoria: "fato" }))).toEqual(["b", "a"]);
    expect(ids(filtrarMemorias(lista, { estado: "ativa" }))).toEqual(["c", "a"]);
    expect(ids(filtrarMemorias(lista, { categoria: "fato", estado: "revisao" }))).toEqual(["b"]);
  });
  it("lista ausente vira vazia", () => {
    expect(filtrarMemorias(undefined)).toEqual([]);
  });
});

describe("pedidos e permissão", () => {
  it("o texto do pedido leva o resumo da memória", () => {
    expect(pedidoDeCorrecao(m())).toBe('Corrija a memória "A van para dez minutos no posto": ');
    expect(pedidoDeEsquecer(m())).toBe('Esqueça a memória "A van para dez minutos no posto"');
    expect(PEDIDO_LEMBRAR).toBe("Lembre que: ");
  });
  it("financeiro só lê; removida não aceita pedido", () => {
    expect(podeMexerNaMemoria("admin")).toBe(true);
    expect(podeMexerNaMemoria("atendente")).toBe(true);
    expect(podeMexerNaMemoria("financeiro")).toBe(false);
    expect(podeMexerNaMemoria(undefined)).toBe(false);
    expect(aceitaPedido(m())).toBe(true);
    expect(aceitaPedido(m({ estado: "removida" }))).toBe(false);
  });
});
