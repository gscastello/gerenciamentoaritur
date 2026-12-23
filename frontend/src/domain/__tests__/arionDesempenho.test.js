import { describe, expect, it } from "vitest";
import {
  PASSO,
  desempenhoDoPainel,
  linhasDoMotor,
  pedidoDeRecuperacao,
  pendentesDoPainel,
  podeVerDesempenho,
  sugestoesDoPainel,
  textoDaMedida,
} from "../arionDesempenho.js";

const med = (valor, amostra, extra = {}) => ({ valor, amostra, ...extra });
const VAZIA = { valor: null, amostra: 0 };

describe("podeVerDesempenho", () => {
  it("só o admin", () => {
    expect(podeVerDesempenho("admin")).toBe(true);
    for (const p of ["atendente", "financeiro", "motorista", undefined, null])
      expect(podeVerDesempenho(p)).toBe(false);
  });
});

describe("textoDaMedida", () => {
  it("sem valor ou sem amostra é 'sem dados', nunca 0", () => {
    expect(textoDaMedida(VAZIA)).toEqual({ texto: "sem dados", semDado: true });
    expect(textoDaMedida(null)).toEqual({ texto: "sem dados", semDado: true });
    expect(textoDaMedida(undefined).texto).toBe("sem dados");
    expect(textoDaMedida({}).texto).toBe("sem dados");
    expect(textoDaMedida(med(0, 0)).texto).toBe("sem dados");
    expect(textoDaMedida(med(5, 0)).texto).toBe("sem dados");
    expect(textoDaMedida(med(Number.NaN, 4)).texto).toBe("sem dados");
    expect(textoDaMedida(med("7", 4)).texto).toBe("sem dados");
  });
  it("não medido diz o motivo", () => {
    expect(textoDaMedida({ valor: null, amostra: 0, motivo: "o banco não guarda" })).toEqual({
      texto: "não medido: o banco não guarda",
      semDado: true,
    });
  });
  it("zero verdadeiro (com amostra) aparece como 0", () => {
    expect(textoDaMedida(med(0, 12))).toEqual({ texto: "0 (amostra 12)", semDado: false });
  });
  it("mostra unidade e só repete a amostra quando difere do valor", () => {
    expect(textoDaMedida(med(80, 10), { unidade: "%" }).texto).toBe("80% (amostra 10)");
    expect(textoDaMedida(med(8, 8)).texto).toBe("8");
    expect(textoDaMedida(med(1234, 1234)).texto).toBe((1234).toLocaleString("pt-BR"));
    expect(textoDaMedida(med(1.5, 2), { unidade: " s" }).semDado).toBe(false);
  });
  it("aceita um formatador (custo em dólar)", () => {
    expect(textoDaMedida(med(0.4, 3), { formatar: (n) => `US$ ${n}` }).texto).toBe(
      "US$ 0.4 (amostra 3)",
    );
  });
});

const MOTOR_ARION = {
  mensagens_recebidas: med(120, 120),
  operacoes: {
    iniciadas: med(10, 10),
    concluidas: med(8, 10),
    falhas: med(1, 10),
  },
  taxa_de_sucesso_pct: med(88.9, 9),
  transferencias_para_humano: med(3, 3),
  tempo_de_processamento_s: { p50: med(1.2, 50), p90: med(4, 50) },
  custo_usd: med(1.5, 40),
  custo_por_operacao_usd: med(0.05, 6),
  recuperacao_de_falhas_pct: VAZIA,
};
const MOTOR_ASSISTENTE = {
  mensagens_recebidas: VAZIA,
  operacoes: { iniciadas: VAZIA, concluidas: VAZIA, falhas: VAZIA },
  taxa_de_sucesso_pct: VAZIA,
  transferencias_para_humano: { valor: null, amostra: 0, motivo: "quem usa já é da equipe" },
  tempo_de_processamento_s: { valor: null, amostra: 0, motivo: "o banco não guarda o tempo" },
  custo_usd: med(0.2, 5),
  custo_por_operacao_usd: VAZIA,
  recuperacao_de_falhas_pct: { valor: null, amostra: 0, motivo: "sem rotina de recuperação" },
};
const linha = (linhas, chave) => linhas.find((l) => l.chave === chave);

describe("linhasDoMotor", () => {
  it("traz as 10 medidas na ordem, com números onde há amostra", () => {
    const l = linhasDoMotor(MOTOR_ARION);
    expect(l.map((x) => x.chave)).toEqual([
      "mensagens",
      "iniciadas",
      "concluidas",
      "falhas",
      "sucesso",
      "transferencias",
      "tempo",
      "custo",
      "custoOperacao",
      "recuperacao",
    ]);
    expect(linha(l, "mensagens").texto).toBe("120");
    expect(linha(l, "sucesso").texto).toContain("%");
    expect(linha(l, "tempo").texto).toContain(" s");
    expect(linha(l, "custo").texto).toContain("US$");
    expect(linha(l, "recuperacao")).toMatchObject({ texto: "sem dados", semDado: true });
  });
  it("Assistente: o que não é medido diz o motivo; sem amostra é 'sem dados'; nunca 0", () => {
    const l = linhasDoMotor(MOTOR_ASSISTENTE);
    expect(linha(l, "transferencias").texto).toBe("não medido: quem usa já é da equipe");
    expect(linha(l, "tempo").texto).toBe("não medido: o banco não guarda o tempo");
    expect(linha(l, "recuperacao").texto).toBe("não medido: sem rotina de recuperação");
    expect(linha(l, "mensagens").texto).toBe("sem dados");
    expect(linha(l, "sucesso").texto).toBe("sem dados");
    expect(l.filter((x) => x.semDado).length).toBe(9);
    for (const x of l) expect(x.texto).not.toMatch(/^0(\s|$)/);
  });
  it("motor vazio ou ausente: tudo 'sem dados'", () => {
    for (const m of [{}, undefined, null]) {
      const l = linhasDoMotor(m);
      expect(l).toHaveLength(10);
      expect(l.every((x) => x.texto === "sem dados" && x.semDado)).toBe(true);
    }
  });
});

describe("desempenhoDoPainel", () => {
  it("separa Arion e Assistente", () => {
    const r = desempenhoDoPainel({
      dados: { dias: 7, arion: MOTOR_ARION, assistente: MOTOR_ASSISTENTE },
    });
    expect(r.dias).toBe(7);
    expect(linha(r.arion, "custo").texto).not.toBe(linha(r.assistente, "custo").texto);
    expect(linha(r.arion, "custo").texto).toContain("1,50");
    expect(linha(r.assistente, "custo").texto).toContain("0,20");
  });
  it("sem dados da fonte (erro, nulo, objeto estranho): null; dias padrão 7", () => {
    expect(desempenhoDoPainel({ erro: "x" })).toBeNull();
    expect(desempenhoDoPainel(null)).toBeNull();
    expect(desempenhoDoPainel("x")).toBeNull();
    expect(desempenhoDoPainel({ dados: {} }).dias).toBe(7);
    expect(desempenhoDoPainel({ dados: { dias: 30 } }).dias).toBe(30);
  });
});

describe("pendentesDoPainel", () => {
  const metricas = { dados: { assistente: { propostas: { aguardando: med(2, 9) } } } };
  const pendentes = {
    dados: {
      contagens: {
        arion: {
          em_execucao_parada_mais_de_10_min: med(1, 4),
          interrompidas_na_janela: VAZIA,
        },
        assistente: {
          em_execucao_parada_mais_de_10_min: VAZIA,
          interrompidas_na_janela: VAZIA,
          propostas_que_falharam_em_24h: med(1, 1),
        },
        tarefas_aguardando_humano: med(3, 3),
        tarefas_que_falharam: VAZIA,
      },
      itens: [
        {
          tipo: "operacao",
          motor: "arion",
          estado: "em_execucao",
          desde: "2026-12-20T10:00:00Z",
          id: "op-1",
          proximo_passo: "conferir_reserva_e_reconciliar",
        },
        {
          tipo: "tarefa",
          motor: "arion",
          estado: "aguardando_humano",
          id: "t-1",
          proximo_passo: "equipe_decide",
        },
        { tipo: "proposta", motor: "assistente", estado: "falhou", id: "p-1", proximo_passo: "?" },
      ],
    },
  };
  it("contagens com 'sem dados' em vez de zero", () => {
    const r = pendentesDoPainel(metricas, pendentes);
    const por = Object.fromEntries(r.contagens.map((c) => [c.rotulo, c.texto]));
    expect(por["Propostas aguardando decisão"]).toBe("2 (amostra 9)");
    expect(por["Operações interrompidas (Arion)"]).toBe("sem dados");
    expect(por["Tarefas que falharam"]).toBe("sem dados");
    expect(por["Tarefas esperando uma pessoa"]).toBe("3");
    expect(r.contagens).toHaveLength(8);
  });
  it("métricas fora do ar: só a contagem de propostas vira 'sem dados'", () => {
    const r = pendentesDoPainel({ erro: "x" }, pendentes);
    expect(r.contagens[0].texto).toBe("sem dados");
    expect(r.contagens[1].texto).toBe("1 (amostra 4)");
  });
  it("itens com próximo passo por código fechado e pedido que só prepara", () => {
    const { itens } = pendentesDoPainel(metricas, pendentes);
    expect(itens).toHaveLength(3);
    expect(itens[0]).toMatchObject({
      chave: "operacao-op-1",
      titulo: "Operação em execução travada",
      motorRotulo: "Arion",
      passo: PASSO.conferir_reserva_e_reconciliar,
    });
    expect(itens[1].titulo).toBe("Tarefa precisa de uma pessoa");
    expect(itens[2].passo).toBe("Pedir ao Arion para conferir");
    expect(itens[2].titulo).toBe("Proposta falhou");
    expect(itens[0].pedido).toBe(
      pedidoDeRecuperacao({ tipo: "operacao", motor: "arion", id: "op-1" }),
    );
  });
  it("fonte pendente fora do ar: null", () => {
    expect(pendentesDoPainel(metricas, { erro: "x" })).toBeNull();
    expect(pendentesDoPainel(metricas, null)).toBeNull();
  });
  it("sem itens e sem contagens: listas vazias, tudo 'sem dados'", () => {
    const r = pendentesDoPainel(null, { dados: {} });
    expect(r.itens).toEqual([]);
    expect(r.contagens.every((c) => c.texto === "sem dados")).toBe(true);
  });
  it("tipo e estado desconhecidos não quebram", () => {
    const r = pendentesDoPainel(null, {
      dados: { itens: [{ tipo: "x", motor: "y", estado: "z", id: 5 }] },
    });
    expect(r.itens[0]).toMatchObject({ titulo: "Item z", motorRotulo: "y", id: "5", desde: null });
    expect(pendentesDoPainel(null, { dados: { itens: [{}] } }).itens[0].titulo).toBe("Item");
  });
});

describe("pedidoDeRecuperacao", () => {
  it("manda preparar e confirmar, nunca executar", () => {
    const t = pedidoDeRecuperacao({ tipo: "operacao", motor: "assistente", id: "abc" });
    expect(t).toContain("operação abc");
    expect(t).toContain("(Assistente)");
    expect(t).toContain("prepare uma proposta");
    expect(t).toContain("Não execute nada sozinho");
  });
  it("tipo e motor desconhecidos", () => {
    expect(pedidoDeRecuperacao({ tipo: "q", motor: "zzz", id: "1" })).toContain("item 1 (zzz)");
  });
});

describe("sugestoesDoPainel", () => {
  const s = {
    tipo: "ensinar_lugar",
    titulo: "Ensinar lugares",
    motivo: "4 correções",
    frase: "Mostre...",
    executa: false,
  };
  it("só as que preparam e têm frase", () => {
    const r = sugestoesDoPainel([
      s,
      { ...s, tipo: "a", executa: true },
      { ...s, tipo: "b", frase: "" },
      { ...s, tipo: "c", frase: 3 },
      null,
    ]);
    expect(r).toEqual([
      {
        chave: "ensinar_lugar-Ensinar lugares",
        titulo: "Ensinar lugares",
        motivo: "4 correções",
        frase: "Mostre...",
      },
    ]);
  });
  it("sem lista: vazio", () => {
    expect(sugestoesDoPainel(undefined)).toEqual([]);
    expect(sugestoesDoPainel("x")).toEqual([]);
  });
});
