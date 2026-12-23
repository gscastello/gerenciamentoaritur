import { assertEquals } from "jsr:@std/assert";
import { lerDias, montarPainel, type Chamar } from "./painelDoArion.ts";

const ok = (data: unknown) => Promise.resolve({ data, error: null });

Deno.test("lerDias limita a janela de 1 a 90 e o padrão é 7", () => {
  assertEquals([lerDias(undefined), lerDias(-3), lerDias(500), lerDias(30)], [7, 1, 90, 30]);
});

Deno.test("monta o painel: ator verificado em p_actor, medida crua e sugestão que só prepara", async () => {
  const chamadas: { rpc: string; args: Record<string, unknown> }[] = [];
  const chamar: Chamar = (rpc, args) => {
    chamadas.push({ rpc, args });
    if (rpc === "rpc_arion_metricas") return ok({ success: true, arion: { mensagens_recebidas: { valor: null, amostra: 0 } } });
    const tema = args.p_tema;
    if (tema === "erros_repetidos") return ok({ success: true, itens: [{ origem: "correcao", detalhe: "leitura_agendado / x", n: 4 }, { origem: "operacao", detalhe: "criar (erro E1)", n: 3 }] });
    if (tema === "sem_resposta") return ok({ success: true, contagens: { perguntas_repetidas_3_ou_mais: { valor: 2, amostra: 9 } } });
    return ok({ success: true, itens: [] });
  };
  const p = await montarPainel(chamar, "admin-1", 7);
  assertEquals(chamadas.length, 4);
  assertEquals(chamadas.every((c) => c.args.p_actor === "admin-1"), true);
  assertEquals("dados" in p.metricas && p.metricas.dados.arion.mensagens_recebidas, { valor: null, amostra: 0 }); // nunca vira 0
  assertEquals(p.sugestoes.map((s) => s.tipo), ["ensinar_lugar", "erro_repetido", "perguntas_repetidas"]);
  assertEquals(p.sugestoes.every((s) => s.executa === false), true);
});

Deno.test("fonte que falha vira erro só naquele bloco; sem amostra mínima, nenhuma sugestão", async () => {
  const chamar: Chamar = (rpc, args) => {
    if (rpc === "rpc_arion_metricas") return Promise.resolve({ data: null, error: { message: "boom" } });
    if (args.p_tema === "operacoes_pendentes") return ok({ success: false, message: "Só o administrador vê." });
    return ok({ success: true, itens: [{ origem: "correcao", detalhe: "leitura_agendado", n: 2 }], contagens: {} });
  };
  const p = await montarPainel(chamar, "a", 7);
  assertEquals(p.metricas, { erro: "boom" });
  assertEquals(p.pendentes, { erro: "Só o administrador vê." });
  assertEquals(p.sugestoes, []);
});

Deno.test("exceção na chamada não derruba o painel", async () => {
  const chamar: Chamar = () => Promise.reject(new Error("rede"));
  const p = await montarPainel(chamar, "a", 7);
  assertEquals("erro" in p.metricas, true);
  assertEquals(p.sugestoes, []);
});
