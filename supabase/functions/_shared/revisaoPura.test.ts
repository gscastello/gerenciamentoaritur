import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  achadosValidos,
  campoVazio,
  decidirRevisao,
  duplicadasDaRevisao,
  evidenciaNaConversa,
  instrucoesDoRevisor,
  precoRevisado,
  type ReservaRevisada,
  reservasParaOPrompt,
  podeTriar,
  triagemLimpa,
  valorNaProva,
} from "./revisaoPura.ts";

const pontos = { ida: ["busca", "rodoviaria", "retorno", "outro"], volta: ["pirapemas", "cantanhede"] };
const base: ReservaRevisada = {
  id: "r1",
  data: "2026-11-14",
  direcao: "ida",
  trip_id: "t-ida-14",
  ponto: "rodoviaria",
  bairro: null,
  embarque: "Parada das vans (São Luís)",
  desembarque: "Cantanhede",
  quantidade: 1,
  valor: 60,
  tipo: "passagem",
  status: "confirmada",
  criada_pelo_bot: true,
  criada_em: "2026-11-12T11:00:00Z",
};
const conversa = `[12/11 08:40] CLIENTE: Quero passagem dia 14, vou estar na parada das vans
[12/11 08:41] CLIENTE: na verdade são 2 pessoas
[12/11 08:42] EQUIPE: Agendado ☑️`;
const ctx = { reservas: [base], conversa, hoje: "2026-11-12", pontos };

Deno.test("revisor: evidência tem de estar na conversa", () => {
  assertEquals(evidenciaNaConversa("na verdade são 2 pessoas", conversa), true);
  assertEquals(evidenciaNaConversa("Na Verdade, SÃO 2 pessoas!", conversa), true);
  assertEquals(evidenciaNaConversa("são 3 pessoas", conversa), false);
  assertEquals(evidenciaNaConversa("oi", conversa), false);
});

Deno.test("revisor: corrige sozinho só com prova e certeza alta; junta os campos da mesma reserva", () => {
  const achados = achadosValidos([
    { reserva_id: "r1", campo: "quantidade", valor_atual: "1", valor_correto: "2", evidencia: "na verdade são 2 pessoas", certeza: "alta", quem_errou: "bot" },
    { reserva_id: "r1", campo: "ponto", valor_atual: "rodoviaria", valor_correto: "retorno", evidencia: "vou estar na parada das vans", certeza: "alta" },
    { reserva_id: "r1", campo: "desembarque", valor_correto: "Pirapemas", evidencia: "vou para Pirapemas", certeza: "alta" }, // sem prova
    { reserva_id: "r1", campo: "tipo", valor_correto: "encomenda", evidencia: "Quero passagem dia 14", certeza: "alta" }, // tipo: pendência
    { reserva_id: "r1", campo: "data", valor_correto: "2026-11-14", evidencia: "Quero passagem dia 14", certeza: "alta" }, // igual: descarta
    { reserva_id: "r1", campo: "bairro", valor_correto: "Turu", evidencia: "vou estar na parada das vans", certeza: "media" }, // média: pendência
    { reserva_id: "rX", campo: "data", valor_correto: "2026-11-15", evidencia: "dia 14", certeza: "alta" }, // outra reserva
    { campo: "preco", reserva_id: "r1", evidencia: "x", valor_correto: "60" }, // campo inválido some
  ]);
  assertEquals(achados.length, 7);
  const r = decidirRevisao(achados, ctx);
  assertEquals(r.correcoes.length, 1);
  assertEquals(r.correcoes[0].quantidade, 2);
  assertEquals(r.correcoes[0].ponto, "retorno");
  assertEquals(r.correcoes[0].motivos.length, 2);
  assertEquals(r.pendencias.map((a) => a.campo).sort(), ["bairro", "tipo"]);
  assertEquals(r.descartados.map((a) => a.campo).sort(), ["data", "data", "desembarque"]);
});

Deno.test("revisor: data no passado ou ponto de outro sentido não são corrigidos sozinhos", () => {
  const conv = `${conversa}\n[12/11 08:50] CLIENTE: é a volta, saio de Cantanhede`;
  const passado = decidirRevisao(
    achadosValidos([{ reserva_id: "r1", campo: "data", valor_correto: "2026-11-10", evidencia: "Quero passagem dia 14", certeza: "alta" }]),
    { ...ctx, conversa: conv },
  );
  assertEquals(passado.correcoes.length, 0);
  assertEquals(passado.pendencias.length, 1);
  // virou Volta mas o ponto (rodoviária) não existe na Volta: tudo vira pendência
  const sentido = decidirRevisao(
    achadosValidos([{ reserva_id: "r1", campo: "sentido", valor_correto: "volta", evidencia: "é a volta, saio de Cantanhede", certeza: "alta" }]),
    { ...ctx, conversa: conv },
  );
  assertEquals(sentido.correcoes.length, 0);
  assertEquals(sentido.pendencias.length, 1);
  // com o ponto junto (e o cliente disse depois da reserva), corrige
  const falas = [{ em: "2026-11-12T11:50:00Z", texto: "é a volta, saio de Cantanhede" }];
  const junto = decidirRevisao(
    achadosValidos([
      { reserva_id: "r1", campo: "sentido", valor_correto: "volta", evidencia: "é a volta, saio de Cantanhede", certeza: "alta" },
      { reserva_id: "r1", campo: "ponto", valor_correto: "cantanhede", evidencia: "saio de Cantanhede", certeza: "alta" },
    ]),
    { ...ctx, conversa: conv, falas },
  );
  assertEquals(junto.correcoes.length, 1);
  assertEquals(junto.correcoes[0].sentido, "volta");
  assertEquals(junto.correcoes[0].ponto, "cantanhede");
});

Deno.test("revisor: duplicada do bot cancela a mais nova; com reserva da equipe vira pendência", () => {
  const dup = { ...base, id: "r2", criada_em: "2026-11-12T11:00:18Z" };
  assertEquals(duplicadasDaRevisao([base, dup]), { cancelar: ["r2"], pendentes: [] });
  const daEquipe = { ...dup, criada_pelo_bot: false };
  assertEquals(duplicadasDaRevisao([base, daEquipe]), { cancelar: [], pendentes: [["r1", "r2"]] });
  assertEquals(duplicadasDaRevisao([base, { ...dup, trip_id: "t-volta-15" }]).cancelar, []);
  assertEquals(duplicadasDaRevisao([base, { ...dup, status: "cancelada" }]).cancelar, []);
});

Deno.test("revisor: preço só pela tabela", () => {
  assertEquals(precoRevisado({ atual: 0, tabela: 80, alteradoPelaEquipe: true }), 80);
  assertEquals(precoRevisado({ atual: null, tabela: 80, alteradoPelaEquipe: false }), 80);
  assertEquals(precoRevisado({ atual: 60, tabela: 80, alteradoPelaEquipe: false }), 80);
  assertEquals(precoRevisado({ atual: 60, tabela: 80, alteradoPelaEquipe: true }), null);
  assertEquals(precoRevisado({ atual: 80, tabela: 80, alteradoPelaEquipe: false }), null);
  assertEquals(precoRevisado({ atual: 0, tabela: null, alteradoPelaEquipe: false }), null);
});

Deno.test("revisor: texto das reservas e instruções", () => {
  const t = reservasParaOPrompt([base], { rodoviaria: "Rodoviária" });
  assertStringIncludes(t, "reserva_id=r1");
  assertStringIncludes(t, "Ida 14/11 (2026-11-14)");
  assertStringIncludes(t, "ponto rodoviaria (Rodoviária)");
  const i = instrucoesDoRevisor({ pontos: "- ida: rodoviaria = Rodoviária", hoje: "2026-11-12" });
  assertStringIncludes(i, "copie LITERALMENTE");
  assert(i.includes("Não aponte preço"));
});

Deno.test("revisor: dia/sentido só mudam sozinhos com prova DEPOIS da reserva; viagem que já saiu não é mexida", async () => {
  const { horaDaEvidencia } = await import("./revisaoPura.ts");
  // caso real: "pra São Luís aqui de Pirapemas" era do pedido ANTERIOR (Volta do dia 11); a reserva (Ida 12) está certa
  const ida = { ...base, id: "r9", data: "2026-11-12", ponto: "outro", embarque: "entrada da vila Itamar, próximo a PRF", criada_em: "2026-11-11T18:10:00Z" };
  const falas = [
    { em: "2026-11-10T23:49:00Z", texto: "queria reservar uma passagem pra São luiz aqui de pirapemas" },
    { em: "2026-11-11T16:46:00Z", texto: "queria reservar 3 vagas pra amanhã" },
    { em: "2026-11-11T16:47:00Z", texto: "vou esperar na entrada da vila Itamar" },
  ];
  const conv = falas.map((f) => f.texto).join("\n");
  assertEquals(horaDaEvidencia("pra São luiz aqui de pirapemas", falas), "2026-11-10T23:49:00Z");
  const achados = achadosValidos([
    { reserva_id: "r9", campo: "sentido", valor_correto: "volta", evidencia: "pra São luiz aqui de pirapemas", certeza: "alta" },
    { reserva_id: "r9", campo: "ponto", valor_correto: "pirapemas", evidencia: "pra São luiz aqui de pirapemas", certeza: "alta" },
  ]);
  const antes = decidirRevisao(achados, { reservas: [ida], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "06:00" });
  assertEquals(antes.correcoes.length, 0); // prova anterior à reserva: não muda sozinho
  assert(antes.pendencias.length >= 1);
  // a mesma Ida às 11h: a viagem já saiu, nada é mexido
  const saiu = decidirRevisao(achados, { reservas: [ida], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "11:00" });
  assertEquals(saiu.correcoes.length + saiu.pendencias.length, 0);
  // cliente corrigiu DEPOIS da reserva: corrige sozinho
  const depois = [...falas, { em: "2026-11-11T19:00:00Z", texto: "na verdade é dia 14" }];
  const r = decidirRevisao(
    achadosValidos([{ reserva_id: "r9", campo: "data", valor_correto: "2026-11-14", evidencia: "na verdade é dia 14", certeza: "alta" }]),
    { reservas: [ida], conversa: depois.map((f) => f.texto).join("\n"), hoje: "2026-11-12", pontos, falas: depois, horaAgora: "06:00" },
  );
  assertEquals(r.correcoes[0]?.data, "2026-11-14");
});

Deno.test("#343: correção do cliente depois da reserva é aplicada mesmo com certeza média", () => {
  const volta = { ...base, id: "r7", direcao: "volta" as const, ponto: "pirapemas", embarque: "Rua do Cajueiro", desembarque: "Em casa (bairro)", criada_em: "2026-11-12T15:14:53Z" };
  const falas = [
    { em: "2026-11-12T15:12:16Z", texto: "Rua do cajueiro" },
    { em: "2026-11-12T15:15:33Z", texto: "Ficaremos na rodoviária" },
  ];
  const conv = falas.map((f) => f.texto).join(" | ");
  const ach = achadosValidos([{ reserva_id: "r7", campo: "desembarque", valor_correto: "Rodoviária", evidencia: "Ficaremos na rodoviária", certeza: "media" }]);
  const r = decidirRevisao(ach, { reservas: [volta], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "14:00" });
  assertEquals(r.correcoes.length, 1);
  assertEquals(r.correcoes[0].desembarque, "Rodoviária");
  // a mesma fala ANTES da reserva, com certeza média: continua pendência
  const antes = decidirRevisao(ach, { reservas: [{ ...volta, criada_em: "2026-11-12T16:00:00Z" }], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "14:00" });
  assertEquals(antes.correcoes.length, 0);
  assertEquals(antes.pendencias.length, 1);
  // dia com certeza média, mesmo depois: pendência (muda a viagem inteira)
  const dia = decidirRevisao(
    achadosValidos([{ reserva_id: "r7", campo: "data", valor_correto: "2026-11-16", evidencia: "Ficaremos na rodoviária", certeza: "media" }]),
    { reservas: [volta], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "14:00" },
  );
  assertEquals(dia.correcoes.length, 0);
});

Deno.test("#389: o que a equipe mudou à mão vence a conversa anterior; cliente depois vira pendência", async () => {
  const { camposMudadosPelaEquipe } = await import("./revisaoPura.ts");
  const BOT = "bot-id";
  // caso real: 4 passageiras no mesmo embarque; pelo Assistente o dono tirou uma (4 → 3)
  const logs = [
    { performed_by: BOT, performed_at: "2026-11-13T10:00:00Z", before_data: { quantity: 1 }, after_data: { quantity: 4 } },
    { performed_by: "dono", performed_at: "2026-11-13T12:00:00Z", before_data: { quantity: 4, pickup_detail: "Piralanches" }, after_data: { quantity: 3, pickup_detail: "Piralanches" } },
    { performed_by: null, performed_at: "2026-11-13T12:05:00Z", before_data: { trip_id: "a" }, after_data: { trip_id: "b" } },
  ];
  const mudou = camposMudadosPelaEquipe(logs, BOT);
  assertEquals(mudou, { quantidade: "2026-11-13T12:00:00Z" }); // o bot e o ator vazio não contam; embarque não mudou

  const r = { ...base, id: "r1", quantidade: 3, criada_em: "2026-11-13T10:00:00Z" };
  const falas = [{ em: "2026-11-13T09:50:00Z", texto: "são 4 pessoas no Piralanches" }];
  const ach = achadosValidos([
    { reserva_id: "r1", campo: "quantidade", valor_atual: "3", valor_correto: "4", evidencia: "são 4 pessoas no Piralanches", certeza: "alta" },
  ]);
  const ctxEquipe = { reservas: [r], conversa: falas[0].texto, hoje: "2026-11-12", pontos, falas, horaAgora: "08:00", mudancasDaEquipe: { r1: mudou } };
  const d = decidirRevisao(ach, ctxEquipe);
  assertEquals(d.correcoes.length, 0); // não volta para 4
  assertEquals(d.pendencias.length, 0);
  assertEquals(d.descartados.length, 1);
  // o cliente escreveu DEPOIS da mudança da equipe: pendência, nunca correção sozinha
  const falasDepois = [...falas, { em: "2026-11-13T13:00:00Z", texto: "na verdade somos 4 no Piralanches" }];
  const achDepois = achadosValidos([
    { reserva_id: "r1", campo: "quantidade", valor_correto: "4", evidencia: "na verdade somos 4 no Piralanches", certeza: "alta" },
  ]);
  const d2 = decidirRevisao(achDepois, { ...ctxEquipe, falas: falasDepois, conversa: falasDepois.map((f) => f.texto).join("\n") });
  assertEquals(d2.correcoes.length, 0);
  assertEquals(d2.pendencias.length, 1);
  // sem mudança da equipe nesse campo, o revisor segue corrigindo como antes
  const d3 = decidirRevisao(ach, { ...ctxEquipe, mudancasDaEquipe: {} });
  assertEquals(d3.correcoes[0]?.quantidade, 4);
});

Deno.test("#377: prova que junta a pergunta da equipe e a resposta do cliente corrige o dia", async () => {
  const { horaDaEvidencia, partesDaEvidencia } = await import("./revisaoPura.ts");
  // caso real: Agendado lançou sexta (13/11); a equipe perguntou o dia e o cliente disse "Sábado"
  const ida = { ...base, id: "r5", data: "2026-11-13", ponto: "busca", bairro: "Paço", criada_em: "2026-11-12T16:40:59Z" };
  const falas = [
    { em: "2026-11-12T16:40:10Z", texto: "Agendado ☑️" },
    { em: "2026-11-12T16:40:40Z", texto: "Qual dia mesmo da sua viagem?" },
    { em: "2026-11-12T16:41:20Z", texto: "Sábado" },
    { em: "2026-11-12T16:41:50Z", texto: "ok vou corrigir" },
  ];
  // a conversa que o revisor manda tem a hora e quem falou em cada linha
  const conv = `[12/11 13:40] EQUIPE: Agendado ☑️
[12/11 13:40] EQUIPE: Qual dia mesmo da sua viagem?
[12/11 13:41] CLIENTE: Sábado
[12/11 13:41] EQUIPE: ok vou corrigir`;
  const prova = "EQUIPE: Qual dia mesmo da sua viagem? / CLIENTE: Sábado";
  assertEquals(partesDaEvidencia(prova), ["qual dia mesmo da sua viagem", "sabado"]);
  assertEquals(evidenciaNaConversa(prova, conv), true);
  assertEquals(horaDaEvidencia(prova, falas), "2026-11-12T16:41:20Z"); // a hora da resposta
  const r = decidirRevisao(
    achadosValidos([
      { reserva_id: "r5", campo: "data", valor_atual: "2026-11-13", valor_correto: "2026-11-14", evidencia: prova, certeza: "alta", quem_errou: "bot" },
    ]),
    { reservas: [ida], conversa: conv, hoje: "2026-11-12", pontos, falas, horaAgora: "13:45" },
  );
  assertEquals(r.correcoes.length, 1);
  assertEquals(r.correcoes[0].data, "2026-11-14");
  // uma parte que não está na conversa derruba a prova inteira
  assertEquals(evidenciaNaConversa("EQUIPE: Qual dia mesmo da sua viagem? / CLIENTE: Domingo", conv), false);
  // data com barra não é separador; hora/rótulo saem; partes curtas demais são ignoradas
  assertEquals(partesDaEvidencia("[12/11 13:41] CLIENTE: dia 14/11 | ok"), ["dia 14 11"]);
  assertEquals(partesDaEvidencia("oi / ok"), []);
  assertEquals(evidenciaNaConversa("oi / ok", conv), false);
});

Deno.test("#401: Ida virou Volta: embarque e desembarque trocam junto com o sentido", () => {
  const ida = {
    ...base,
    id: "r22",
    data: "2026-11-22",
    ponto: "busca",
    bairro: "Cohab Anil III",
    embarque: "Condomínio home Practice",
    desembarque: "Praça da Cruz",
    criada_em: "2026-11-14T13:01:00Z",
  };
  const falas = [{ em: "2026-11-14T13:05:00Z", texto: "Volta - Cantanhede para São Luís - 22/11" }];
  const achados = achadosValidos([
    { reserva_id: "r22", campo: "sentido", valor_correto: "volta", evidencia: "Volta - Cantanhede para São Luís - 22/11", certeza: "alta" },
    { reserva_id: "r22", campo: "ponto", valor_correto: "cantanhede", evidencia: "Volta - Cantanhede para São Luís - 22/11", certeza: "alta" },
    { reserva_id: "r22", campo: "embarque", valor_correto: "Praça da Cruz", evidencia: "Volta - Cantanhede para São Luís", certeza: "media" },
  ]);
  const r = decidirRevisao(achados, { reservas: [ida], conversa: falas[0].texto, hoje: "2026-11-14", pontos, falas, horaAgora: "10:15" });
  assertEquals(r.correcoes.length, 1);
  const c = r.correcoes[0];
  assertEquals(c.sentido, "volta");
  assertEquals(c.embarque, "Praça da Cruz");
  assertEquals(c.desembarque, "Condomínio home Practice, Cohab Anil III");
  assertEquals(c.bairro, null);
  assertEquals(r.pendencias.length, 0);
});

Deno.test("#410: com o 'Atualizado ☑️' da equipe, certeza média corrige — inclusive dia e sentido com prova anterior", () => {
  const ida = { ...base, id: "r40", data: "2026-11-20", criada_em: "2026-11-14T13:00:00Z" };
  const falas = [{ em: "2026-11-14T12:00:00Z", texto: "na verdade é dia 21, pode mudar?" }];
  const achados = achadosValidos([
    { reserva_id: "r40", campo: "data", valor_correto: "2026-11-21", evidencia: "na verdade é dia 21", certeza: "media" },
    { reserva_id: "r40", campo: "embarque", valor_correto: "Rodoviária, plataforma 3", evidencia: "na verdade é dia 21", certeza: "media" },
  ]);
  const ctxBase = { reservas: [ida], conversa: falas[0].texto, hoje: "2026-11-14", pontos, falas, horaAgora: "10:00" };
  // sem a marca: prova anterior + certeza média = pendência
  const semMarca = decidirRevisao(achados, ctxBase);
  assertEquals(semMarca.correcoes.length, 0);
  assertEquals(semMarca.pendencias.length, 2);
  // com a marca: corrige os dois
  const comMarca = decidirRevisao(achados, { ...ctxBase, confirmadoPelaEquipe: true });
  assertEquals(comMarca.correcoes.length, 1);
  assertEquals(comMarca.correcoes[0].data, "2026-11-21");
  assertEquals(comMarca.correcoes[0].embarque, "Rodoviária, plataforma 3");
  // certeza baixa nunca corrige sozinha
  const baixa = decidirRevisao(
    achadosValidos([{ reserva_id: "r40", campo: "data", valor_correto: "2026-11-22", evidencia: "na verdade é dia 21", certeza: "baixa" }]),
    { ...ctxBase, confirmadoPelaEquipe: true },
  );
  assertEquals(baixa.correcoes.length, 0);
});

Deno.test("#426 revisor: o lugar diz o sentido — não corrige para o contra e aponta a reserva que já está contra", () => {
  // reserva futura já errada: Volta "saindo de Pirapemas (Retorno das Vans)"
  const errada: ReservaRevisada = { ...base, id: "r2", direcao: "volta", ponto: "pirapemas", embarque: "Retorno das Vans", desembarque: null };
  const r = decidirRevisao([], { ...ctx, reservas: [errada] });
  assertEquals(r.correcoes, []);
  assertEquals(r.pendencias.map((a) => [a.reserva_id, a.campo]), [["r2", "sentido"]]);
  assertStringIncludes(r.pendencias[0].explicacao, "São Luís");
  // correção de sentido que deixaria o embarque em São Luís numa Volta: vira pendência
  // (a troca de embarque e desembarque não resolve: os dois são de São Luís)
  const ida: ReservaRevisada = { ...base, id: "r3", ponto: "retorno", embarque: "Retorno das Vans", desembarque: "Aeroporto" };
  const achados = achadosValidos([
    { reserva_id: "r3", campo: "sentido", valor_atual: "ida", valor_correto: "volta", evidencia: "Quero passagem dia 14", certeza: "alta" },
    { reserva_id: "r3", campo: "ponto", valor_atual: "retorno", valor_correto: "pirapemas", evidencia: "Quero passagem dia 14", certeza: "alta" },
    { reserva_id: "r3", campo: "embarque", valor_atual: "Retorno das Vans", valor_correto: "Retorno das Vans", evidencia: "Quero passagem dia 14", certeza: "alta" },
  ]);
  const d = decidirRevisao(achados, { ...ctx, reservas: [ida], confirmadoPelaEquipe: true });
  assertEquals(d.correcoes, []);
  assert(d.pendencias.some((a) => a.reserva_id === "r3"));
  // a reserva certa do exemplo base não vira pendência
  assertEquals(decidirRevisao([], ctx).pendencias, []);
});

Deno.test("#464 revisor: campo vazio preenchido com o que o cliente escreveu (certeza média, valor na prova)", () => {
  const vazia: ReservaRevisada = { ...base, id: "rv", direcao: "volta", ponto: "pirapemas", embarque: null, desembarque: null, bairro: null };
  const conv = `[12/11 08:40] CLIENTE: Até no retorno
[12/11 08:41] CLIENTE: 1 vaga pra buscar na rua do matadouro
[12/11 08:42] EQUIPE: Agendado ☑️`;
  const achados = achadosValidos([
    { reserva_id: "rv", campo: "desembarque", valor_atual: "—", valor_correto: "Retorno das Vans", evidencia: "Até no retorno", certeza: "media" },
    { reserva_id: "rv", campo: "embarque", valor_atual: "—", valor_correto: "Rua do Matadouro", evidencia: "1 vaga pra buscar na rua do matadouro", certeza: "media" },
    // valor que não está na prova: continua pendência
    { reserva_id: "rv", campo: "bairro", valor_atual: "—", valor_correto: "Turu", evidencia: "Até no retorno", certeza: "media" },
  ]);
  const r = decidirRevisao(achados, { reservas: [vazia], conversa: conv, hoje: "2026-11-12", pontos });
  assertEquals(r.correcoes.length, 1);
  assertEquals(r.correcoes[0].desembarque, "Retorno das Vans");
  assertEquals(r.correcoes[0].embarque, "Rua do Matadouro");
  assertEquals(r.pendencias.map((a) => a.campo), ["bairro"]);
  // campo já preenchido não é trocado com certeza média e prova anterior
  const cheia = { ...vazia, id: "rc", desembarque: "Rodoviária" };
  const troca = decidirRevisao(achadosValidos([{ reserva_id: "rc", campo: "desembarque", valor_correto: "Retorno das Vans", evidencia: "Até no retorno", certeza: "media" }]), { reservas: [cheia], conversa: conv, hoje: "2026-11-12", pontos });
  assertEquals(troca.correcoes.length, 0);
  assertEquals(campoVazio("Em casa (bairro)"), false);
  assertEquals(campoVazio("—"), true);
  assertEquals(campoVazio("Endereço a confirmar"), true);
  assertEquals(campoVazio("Rua do Sol"), false);
  assertEquals(valorNaProva("Retorno das Vans", "até no RETORNO"), true);
  assertEquals(valorNaProva("Turu", "vou estar na parada"), false);
});

Deno.test("#476 dia ou sentido errado (certeza alta) numa viagem até 7 dias vai para a faixa vermelha", async () => {
  const { pendenciaDeDiaOuSentido } = await import("./revisaoPura.ts");
  const reservas = [{ id: "r1", data: "2026-11-23" }, { id: "r2", data: "2026-11-30" }];
  const hoje = "2026-11-19";
  // caso real (fictício): pediu domingo 22/11, a reserva ficou na segunda 23/11
  assertEquals(pendenciaDeDiaOuSentido([{ reserva_id: "r1", campo: "data", certeza: "alta" }], reservas, hoje), true);
  assertEquals(pendenciaDeDiaOuSentido([{ reserva_id: "r1", campo: "sentido", certeza: "alta" }], reservas, hoje), true);
  // certeza média, outro campo ou viagem longe: fila comum
  assertEquals(pendenciaDeDiaOuSentido([{ reserva_id: "r1", campo: "data", certeza: "media" }], reservas, hoje), false);
  assertEquals(pendenciaDeDiaOuSentido([{ reserva_id: "r1", campo: "embarque", certeza: "alta" }], reservas, hoje), false);
  assertEquals(pendenciaDeDiaOuSentido([{ reserva_id: "r2", campo: "data", certeza: "alta" }], reservas, hoje), false);
  assertEquals(pendenciaDeDiaOuSentido([], reservas, hoje), false);
});

Deno.test("#490 desistência: cancela sozinho só quando é claro; qualquer dúvida vira pendência", async () => {
  const { decidirCancelamentos, cancelamentosValidos, mensagemDeCancelamento } = await import("./revisaoPura.ts");
  const reserva = (x: Record<string, unknown> = {}) => ({
    id: "r1", data: "2026-11-23", direcao: "volta" as const, trip_id: "t1", ponto: "pirapemas", bairro: null, embarque: "Rua A",
    desembarque: null, quantidade: 1, valor: 60, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true,
    criada_em: "2026-11-21T15:05:00+00:00", ...x,
  });
  // caso real (fictício): a passageira desmarca na véspera
  const frase = "Boa noite! Desculpe, estou desmarcando minha passagem, minha excursão vai sair pela manhã";
  const caso = (o: {
    texto?: string; evidencia?: string; certeza?: string; quem?: "cliente" | "equipe"; em?: string; reservas?: unknown[];
    depois?: { quem: "cliente" | "equipe"; texto: string }[]; pagas?: string[]; equipe?: boolean; mexida?: string;
  } = {}) => {
    const texto = o.texto ?? frase;
    const falas = [
      { em: o.em ?? "2026-11-23T00:50:00.000Z", texto, quem: o.quem ?? "cliente" as const },
      ...(o.depois ?? []).map((d) => ({ em: "2026-11-23T01:30:00.000Z", ...d })),
    ];
    return decidirCancelamentos(
      cancelamentosValidos([{ reserva_id: "r1", evidencia: o.evidencia ?? texto, certeza: o.certeza ?? "alta" }]),
      {
        // deno-lint-ignore no-explicit-any
        reservas: (o.reservas ?? [reserva()]) as any,
        conversa: falas.map((f) => f.texto).join("\n"),
        falas,
        pagas: o.pagas,
        confirmadoPelaEquipe: o.equipe,
        mexidaPelaEquipe: o.mexida ? { r1: o.mexida } : undefined,
      },
    );
  };
  const cancela = (o?: Parameters<typeof caso>[0]) => caso(o).cancelar.map((c) => c.reserva_id);
  assertEquals(cancela(), ["r1"]);
  assertEquals(caso().pendencias, []);
  // sem a frase na conversa: descartado, nem pendência
  assertEquals(caso({ evidencia: "não quero mais viajar com vocês" }), { cancelar: [], pendencias: [] });
  const vira = (o: Parameters<typeof caso>[0], motivo: string) => {
    const r = caso(o);
    assertEquals(r.cancelar, [], motivo);
    assertEquals(r.pendencias.length, 1, motivo);
    assertEquals(r.pendencias[0].includes(motivo), true, r.pendencias[0]);
  };
  vira({ quem: "equipe" }, "não é do cliente");
  vira({ em: "2026-11-21T10:00:00.000Z" }, "antes da reserva");
  vira({ texto: "minha excursão vai sair pela manhã" }, "não diz que ele desiste");
  vira({ certeza: "media" }, "certeza media");
  vira({ texto: "Posso cancelar minha passagem?" }, "pergunta");
  vira({ texto: "Vou desmarcar segunda e marca pra quarta" }, "mudança de dia");
  vira({ texto: "Cancela, vou remarcar depois" }, "mudança de dia");
  vira({ pagas: ["r1"] }, "paga");
  vira({ depois: [{ quem: "cliente", texto: "mudei de ideia, vou sim" }] }, "voltado atrás");
  vira({ depois: [{ quem: "equipe", texto: "Agendado ☑️" }] }, "marcou a conversa depois");
  vira({ mexida: "2026-11-23T01:00:00+00:00" }, "mexeu na reserva depois");
  vira({ reservas: [reserva({ tipo: "encomenda" })] }, "encomenda");
  vira({ reservas: [reserva({ quantidade: 3 })], texto: "Cancela uma passagem por favor" }, "3 passagens");
  assertEquals(cancela({ reservas: [reserva({ quantidade: 3 })], texto: "Pode cancelar todas as passagens" }), ["r1"]);
  // mexida ANTES da frase não impede
  assertEquals(cancela({ mexida: "2026-11-22T10:00:00+00:00" }), ["r1"]);
  // duas reservas: só com a frase dizendo qual
  const duas = [reserva(), reserva({ id: "r2", direcao: "ida", data: "2026-11-25" })];
  vira({ reservas: duas }, "não aponta só para esta reserva");
  assertEquals(cancela({ reservas: duas, texto: "Cancela a volta de segunda por favor" }), ["r1"]);
  vira({ reservas: duas, texto: "Cancela a ida por favor" }, "não aponta só para esta reserva"); // o modelo apontou a outra
  // frases reais (histórico de novembro)
  for (const t of ["Pode cancelar, não conseguirei ir", "Olá\nBoa noite\nPreciso cancelar a passagem", "Eu não vou mais amanhã não viu", "Gostaria de cancelar minha reserva de passagem, não vou poder ir amanhã", "Boa noite, não vou poder ir amanhã mais não, minha filha não ta bem!", "Eu não vou mais", "Cancela"]) {
    assertEquals(cancela({ texto: t, em: "2026-11-22T20:00:00.000Z" }), ["r1"], t);
  }
  vira({ texto: "boa noite, tem como desmarcar" }, "pergunta");
  vira({ texto: "Desculpa aí a menina que ia comigo não vai mais" }, "outra pessoa");
  vira({ texto: "Minha mãe não vai mais" }, "outra pessoa");
  // "hoje"/"amanhã" contam do dia da mensagem: a reserva de outro dia não é a citada
  vira({ texto: "Não vou mais hoje", em: "2026-11-22T11:00:00.000Z" }, "não aponta só para esta reserva");
  assertEquals(cancela({ texto: "Não vou mais hoje", em: "2026-11-23T11:00:00.000Z" }), ["r1"]);
  // 22/11 às 23h52 em São Luís já é 23/11 em UTC
  assertEquals(cancela({ texto: "Não vou mais amanhã", em: "2026-11-23T02:52:00.000Z" }), ["r1"]);
  // "Atualizado ☑️" da equipe: certeza média basta
  assertEquals(cancela({ certeza: "media", equipe: true }), ["r1"]);
  assertEquals(
    mensagemDeCancelamento([reserva()], { hoje: "2026-11-22", nome: "Maria Souza" }),
    "Maria, cancelei a passagem da Volta de amanhã (23/11), como você pediu. Se foi engano ou quiser remarcar, é só responder aqui.",
  );
  assertEquals(mensagemDeCancelamento([], { hoje: "2026-11-22" }), null);
});

Deno.test("#497: Volta sem desembarque não é pendência; lugar escrito pelo cliente continua", async () => {
  const { soFaltaDesembarqueDaVolta } = await import("./revisaoPura.ts");
  const reserva = (direcao: "ida" | "volta", desembarque: string | null) => ({
    id: "r1", data: "2026-11-28", direcao, trip_id: "t", ponto: "pirapemas", bairro: null, embarque: "Rua A", desembarque,
    quantidade: 1, valor: 60, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true, criada_em: "2026-11-22T16:43:00Z",
  });
  const achado = (valor: string | null) => ({
    reserva_id: "r1", campo: "desembarque" as const, valor_atual: null, valor_correto: valor, evidencia: "meu irmão vai no sábado",
    quem_errou: "desconhecido" as const, certeza: "media" as const, explicacao: "",
  });
  assertEquals(soFaltaDesembarqueDaVolta(achado(null), reserva("volta", null)), true);
  assertEquals(soFaltaDesembarqueDaVolta(achado("São Luís"), reserva("volta", "")), true);
  // o cliente disse o lugar, a reserva tem outro, ou é Ida: continua valendo
  assertEquals(soFaltaDesembarqueDaVolta(achado("Terminal do Maracanã"), reserva("volta", null)), false);
  assertEquals(soFaltaDesembarqueDaVolta(achado("São Luís"), reserva("volta", "Rodoviária")), false);
  assertEquals(soFaltaDesembarqueDaVolta(achado(null), reserva("ida", null)), false);
});

Deno.test("triagem do revisor só fecha sem achado, cancelamento nem pendência (#566)", () => {
  assert(triagemLimpa({ achados: [], cancelamentos: [], equipe_precisa_agir: false }));
  assert(triagemLimpa({}));
  assert(!triagemLimpa(null));
  assert(!triagemLimpa({ achados: [], equipe_precisa_agir: true }));
  assert(!triagemLimpa({ cancelamentos: [{ reserva_id: "r1", evidencia: "não vou mais" }] }));
});

Deno.test("desistência ou Atualizado da equipe pulam a triagem barata (#566)", () => {
  const fala = (texto: string, quem: "cliente" | "equipe" = "cliente") => ({ em: "2026-11-30T10:00:00Z", texto, quem });
  assert(podeTriar([fala("bom dia, amanhã cedo tô lá")], false));
  assert(!podeTriar([fala("bom dia")], true));
  assert(!podeTriar([fala("não vou mais, pode cancelar")], false));
  assert(!podeTriar([fala("pode despachar minha passagem")], false));
  assert(podeTriar([fala("o cliente desistiu?", "equipe")], false));
});

Deno.test("desistência com frase fora da lista cancela pela intenção lida, sem 2ª chamada", async () => {
  const { decidirCancelamentos, cancelamentosValidos } = await import("./revisaoPura.ts");
  const falas = [{ quem: "cliente", texto: "Não irei amanhã", em: "2026-12-06T18:00:00-03:00" }];
  const reservas = [{ id: "r1", criada_em: "2026-12-06T10:00:00-03:00", data: "2026-12-07", direcao: "ida", quantidade: 1, tipo: "passagem" }];
  const decidir = (intencao: string, certeza = "alta", pagas: string[] = []) =>
    decidirCancelamentos(
      cancelamentosValidos([{ reserva_id: "r1", evidencia: "Não irei amanhã", certeza, intencao }]),
      { reservas, falas, conversa: "Não irei amanhã", pagas } as never,
    ).cancelar.length;
  if (decidir("cancelar_tudo") !== 1) throw new Error("deveria cancelar");
  if (decidir("mudar") !== 0) throw new Error("mudança não cancela");
  if (decidir("cancelar_tudo", "media") !== 0) throw new Error("certeza média não cancela");
  if (decidir("cancelar_tudo", "alta", ["r1"]) !== 0) throw new Error("paga não cancela");
});

Deno.test("#611: áudio que cita o pedido antigo e termina em \"tá bom?\" cancela", async () => {
  const { decidirCancelamentos, cancelamentosValidos } = await import("./revisaoPura.ts");
  const decidir = (texto: string, evidencia: string) =>
    decidirCancelamentos(
      cancelamentosValidos([{ reserva_id: "r1", evidencia, certeza: "alta", intencao: "cancelar_tudo" }]),
      {
        reservas: [{ id: "r1", criada_em: "2026-12-08T07:00:00-03:00", data: "2026-12-08", direcao: "volta", quantidade: 1, tipo: "passagem" }],
        falas: [{ quem: "cliente", texto, em: "2026-12-08T10:00:00-03:00" }],
        conversa: texto,
      } as never,
    ).cancelar.length;
  const audio = "[áudio: Eu já tinha pedido para você reservar uma passagem, mas não vai dar tempo. Então eu quero que você cancele para mim, tá bom? Pode cancelar a passagem de hoje, tá bom?]";
  if (decidir(audio, "Pode cancelar a passagem de hoje, tá bom?") !== 1) throw new Error("deveria cancelar");
  for (const t of ["Posso cancelar a passagem de hoje?", "Cancela a de hoje e reservar pra amanhã, tá bom?"]) {
    if (decidir(t, t) !== 0) throw new Error(t);
  }
});

Deno.test("cancelamento: confirmação no fim, quem não vai dito pelo modelo e trecho que aponta a reserva", async () => {
  const { decidirCancelamentos, cancelamentosValidos } = await import("./revisaoPura.ts");
  const r = (id: string, data: string, direcao: "ida" | "volta") => ({ id, criada_em: "2026-12-01T10:00:00-03:00", data, direcao, quantidade: 1, tipo: "passagem" });
  const decidir = (texto: string, o: { evidencia?: string; quem?: string; reservas?: unknown[]; alvo?: string; tipo?: string } = {}) =>
    decidirCancelamentos(
      cancelamentosValidos([{ reserva_id: o.alvo ?? "r1", evidencia: o.evidencia ?? texto, certeza: "alta", intencao: "cancelar_tudo", quem_desiste: o.quem }]),
      {
        reservas: (o.reservas ?? [{ ...r("r1", "2026-12-05", "volta"), tipo: o.tipo ?? "passagem" }]),
        falas: [{ quem: "cliente", texto, em: "2026-12-03T10:00:00-03:00" }],
        conversa: texto,
      } as never,
    );
  const cancela = (t: string, o?: Parameters<typeof decidir>[1]) => decidir(t, o).cancelar.map((c) => c.reserva_id);
  // 1) "…, entendeu?" é confirmação; o pedido em forma de pergunta continua pergunta
  assertEquals(cancela("Cancela essa passagem, porque eu falei com o senhor, entendeu? Era pra outra pessoa. Só cancela ela mesmo."), ["r1"]);
  assertEquals(cancela("Pode cancelar minha passagem, sabe?"), ["r1"]);
  for (const t of ["Posso cancelar?", "Seu Ari, cancela?", "Seu Ari, posso cancelar?", "Entendeu? Cancela a passagem", "Cancela a passagem? Ou deixo?"]) {
    assertEquals(cancela(t), [], t);
  }
  // 2a) o modelo diz quem não vai: "meu amigo" é vocativo
  const vocativo = "Meu amigo, cancela pra mim a passagem";
  assertEquals(cancela(vocativo), []); // sem a resposta do modelo, vale a trava das palavras
  assertEquals(cancela(vocativo, { quem: "outra_pessoa" }), []);
  assertEquals(cancela(vocativo, { quem: "cliente" }), ["r1"]);
  assertEquals(cancela("Minha mãe não vai mais", { quem: "outra_pessoa" }), []);
  assertEquals(cancela("Eu não vou mais"), ["r1"]);
  assertEquals(cancela("Eu não vou mais", { quem: "outra_pessoa" }), []);
  assertEquals(cancelamentosValidos([{ reserva_id: "r1", evidencia: "x", quem_desiste: "ninguém" }])[0].quem_desiste, undefined);
  // 2b) o áudio inteiro cita dias que se contradizem: vale o trecho, se aponta uma só de várias
  const duas = [r("r1", "2026-12-04", "ida"), r("r2", "2026-12-05", "volta")];
  const audio = "Meu amigo, cancela pra mim a volta do sábado, porque eu vou amanhã, mas vou ter que voltar amanhã mesmo. Eu vou só na ida mesmo.";
  const trecho = "cancela pra mim a volta do sábado";
  assertEquals(cancela(audio, { quem: "cliente", evidencia: trecho, reservas: duas, alvo: "r2" }), ["r2"]);
  assertEquals(cancela(audio, { quem: "cliente", evidencia: trecho, reservas: duas, alvo: "r1" }), []); // o modelo apontou a outra
  assertEquals(cancela(audio, { quem: "cliente", evidencia: "cancela pra mim", reservas: duas, alvo: "r2" }), []); // trecho sem dizer qual
  // uma reserva só: o trecho não substitui o áudio que cita outro dia
  assertEquals(cancela("Não vou mais amanhã, cancela a de sábado", { evidencia: "cancela a de sábado", reservas: [r("r1", "2026-12-05", "volta")] }), []);
  // 3) "despachar" uma encomenda nunca cancela sozinho
  assertEquals(cancela("Vou despachar a encomenda, pode cancelar", { tipo: "encomenda" }), []);
});

Deno.test("instruções do revisor: despachar o agendamento é desistir; na dúvida, certeza baixa", async () => {
  const { instrucoesDoRevisor, FERRAMENTA_DA_REVISAO } = await import("./revisaoPura.ts");
  const t = instrucoesDoRevisor({ pontos: "", hoje: "2026-12-14" });
  assert(t.includes('"Despachar o agendamento"'));
  assert(t.includes("ENCOMENDA é enviar"));
  assert(t.includes('certeza "baixa" (vira pendência'));
  const itens = FERRAMENTA_DA_REVISAO.input_schema.properties.cancelamentos.items;
  assert(itens.required.includes("quem_desiste"));
});

Deno.test("revisor: passagem e encomenda na mesma viagem não são repetidas", () => {
  const encomenda = { ...base, id: "r2", tipo: "encomenda" as const, criada_em: "2026-11-12T11:00:18Z" };
  assertEquals(duplicadasDaRevisao([base, encomenda]), { cancelar: [], pendentes: [] });
});

Deno.test("#841 revisor: encomenda futura com lugares trocados vira pendência, nunca correção calada", () => {
  const trocada: ReservaRevisada = { ...base, id: "re", tipo: "encomenda", direcao: "volta", ponto: null, embarque: "Retorno das Vans", desembarque: "Rua do Sol, Pirapemas" };
  const r = decidirRevisao([], { ...ctx, reservas: [trocada] });
  assertEquals(r.correcoes, []);
  assertEquals(r.pendencias.map((a) => [a.reserva_id, a.campo]), [["re", "sentido"]]);
  // a certa não vira pendência
  const certa: ReservaRevisada = { ...trocada, id: "rf", embarque: "Rua do Sol, Pirapemas", desembarque: "Retorno das Vans" };
  assertEquals(decidirRevisao([], { ...ctx, reservas: [certa] }).pendencias, []);
});

Deno.test("revisor confere a cidade da Volta pelas pistas: pendência, nunca correção (issue #841)", async () => {
  const { cidadeDaVoltaContraAsPistas } = await import("./revisaoPura.ts");
  const r = { direcao: "volta" as const, tipo: "passagem" as const, ponto: "cantanhede", data: "2030-01-10" };
  const pistas = { cidade: "pirapemas", aviso: "Rua das Flores só existe em Pirapemas na base de lugares" };
  const base = { cidadeEscrita: null, pistas, pontoMudadoPelaEquipe: false };
  const p = cidadeDaVoltaContraAsPistas(r, base);
  assertEquals(typeof p, "string");
  assertEquals(p?.includes("pirapemas"), true);
  assertEquals(cidadeDaVoltaContraAsPistas({ ...r, ponto: "pirapemas" }, base), null);
  assertEquals(cidadeDaVoltaContraAsPistas(r, { ...base, cidadeEscrita: "cantanhede" }), null);
  assertEquals(cidadeDaVoltaContraAsPistas(r, { ...base, pontoMudadoPelaEquipe: true }), null);
  assertEquals(cidadeDaVoltaContraAsPistas(r, { ...base, pistas: null }), null);
  assertEquals(cidadeDaVoltaContraAsPistas({ ...r, direcao: "ida" }, base), null);
  assertEquals(cidadeDaVoltaContraAsPistas({ ...r, tipo: "encomenda" }, base), null);
});
