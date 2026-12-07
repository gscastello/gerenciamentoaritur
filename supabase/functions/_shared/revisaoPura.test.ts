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
  // sem a frase na conversa: vale a fala real do cliente que passa em todas as travas (#556); se nenhuma passa, descartado, nem pendência
  assertEquals(caso({ evidencia: "não quero mais viajar com vocês" }), { cancelar: [{ reserva_id: "r1", evidencia: frase }], pendencias: [] });
  assertEquals(caso({ evidencia: "não quero mais viajar com vocês", texto: "Posso desmarcar?" }), { cancelar: [], pendencias: [] });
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
  // "despachar" o agendamento/a passagem também é desistir
  for (const t of ["Pode despachar o agendamento", "Bom dia, pode despachar a passagem, não vou mais"]) {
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
  // mesmo com a marca da equipe, a frase tem de apontar esta reserva
  vira({ equipe: true, texto: "Não vou mais na ida" }, "não aponta só para esta reserva");
  vira({ equipe: true, reservas: duas, texto: "Não vou mais" }, "não aponta só para esta reserva");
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

Deno.test("#548 desistência: frases reais que faltavam cancelam; encomenda, terceiro e pergunta real não", async () => {
  const { decidirCancelamentos, cancelamentosValidos } = await import("./revisaoPura.ts");
  const reserva = (x: Record<string, unknown> = {}) => ({
    id: "r1", data: "2026-11-23", direcao: "volta" as const, trip_id: "t1", ponto: "pirapemas", bairro: null, embarque: "Rua A",
    desembarque: null, quantidade: 1, valor: 60, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true,
    criada_em: "2026-11-21T15:05:00+00:00", ...x,
  });
  const decide = (falas: { texto: string; em?: string }[], o: { evidencia?: string; quantidade?: number } = {}) => {
    const lista = falas.map((f, i) => ({ em: f.em ?? `2026-11-22T2${i}:00:00.000Z`, texto: f.texto, quem: "cliente" as const }));
    return decidirCancelamentos(
      cancelamentosValidos([{ reserva_id: "r1", evidencia: o.evidencia ?? lista[0].texto, certeza: "alta" }]),
      // deno-lint-ignore no-explicit-any
      { reservas: [reserva({ quantidade: o.quantidade ?? 1 })] as any, conversa: lista.map((f) => f.texto).join("\n"), falas: lista },
    );
  };
  const cancela = (texto: string, quantidade = 1) => decide([{ texto }], { quantidade }).cancelar.map((c) => c.reserva_id);
  for (const t of [
    "Boa tarde, não tem como eu ir",
    "Não dá pra ir amanhã",
    "não dá para viajar",
    "Não poderei ir",
    "Não consigo viajar amanhã",
    "Pode despachar a passagem",
    "Despacha a viagem de amanhã",
    "Amanhã tá despachado",
    "Não vou mais, viu?",
    "Não dá pra ir não, tá?",
    "Cancela, ok?",
    "Não vou mais entendeu?",
  ]) assertEquals(cancela(t), ["r1"], t);
  // a reserva inteira com mais de uma passagem
  for (const t of ["Cancela as duas passagens", "Não vamos mais, cancela os dois", "Pode cancelar ambas", "Cancela as 3 passagens"]) {
    assertEquals(cancela(t, t.includes("3") ? 3 : 2), ["r1"], t);
  }
  assertEquals(cancela("Cancela a das duas horas", 2), [], "duas horas não é 'as duas'");
  // negativos: viram pendência
  for (const t of [
    "Vou despachar uma encomenda amanhã",
    "A encomenda de amanhã tá despachada",
    "Minha irmã não vai mais",
    "Se for de ônibus não quero",
    "Não tem como eu ir mais cedo?",
    "Posso cancelar?",
  ]) assertEquals(cancela(t), [], t);
  // a frase do modelo falha numa trava, mas a fala mais recente do cliente passa em todas: cancela com ela
  const r = decide([{ texto: "Pode cancelar?" }, { texto: "Não vou mais, pode tirar meu nome" }], { evidencia: "Pode cancelar?" });
  assertEquals(r.cancelar, [{ reserva_id: "r1", evidencia: "Não vou mais, pode tirar meu nome" }]);
  assertEquals(r.pendencias, []);
  // nenhuma fala passa: pendência com o motivo da frase do modelo
  const s = decide([{ texto: "Posso cancelar?" }, { texto: "obrigado" }], { evidencia: "Posso cancelar?" });
  assertEquals(s.cancelar, []);
  assertStringIncludes(s.pendencias[0], "pergunta");
  // "não dá pra ir" com complemento é outro pedido, não desistência; terceiro pelo nome, condição, incerteza e data distante
  for (const t of [
    "Não dá pra ir cedo",
    "Não dá pra ir mais cedo",
    "Não dá pra ir às 5, pode ser às 14h",
    "Não consigo ir no primeiro carro",
    "Não consigo ir no ponto, me busca em casa",
    "Não dá pra ir lá no posto",
    "Não dá pra ir pra rodoviária",
    "Não consigo ir sozinha, vou com minha filha",
    "Não tem como eu ir pra casa buscar a bolsa",
    "A Maria não vai mais",
    "Se chover não vou mais",
    "Acho que não vou poder ir",
    "Talvez eu cancele",
    "Pode ser que eu não vá, cancela se eu não avisar",
    "Mês que vem não vou poder ir",
    "Semana que vem não dá pra ir",
  ]) assertEquals(cancela(t), [], t);
  // o cliente falou depois da desistência (além de "ok"/"obrigado"): não cancela, nem pela segunda tentativa
  for (const depois of [
    "pensando bem vou",
    "consegui, vou",
    "deu certo, vou viajar",
    "pode manter minha vaga",
    "deixa minha vaga",
    "mantém a reserva",
    "vou viajar sim",
    "me espera que eu vou",
    "esquece o que eu falei",
  ]) {
    assertEquals(decide([{ texto: "Não vou mais" }, { texto: depois }]).cancelar, [], depois);
    assertEquals(decide([{ texto: "Posso cancelar?" }, { texto: "Não vou mais" }, { texto: depois }], { evidencia: "Posso cancelar?" }).cancelar, [], depois);
  }
  for (const depois of ["ok", "Obrigada", "ta bom obrigado", "👍"]) {
    assertEquals(decide([{ texto: "Não vou mais" }, { texto: depois }]).cancelar.length, 1, depois);
  }
  // a fala de antes da reserva não serve de reserva
  const t = decide([{ texto: "Posso cancelar?" }, { texto: "Não vou mais", em: "2026-11-20T10:00:00.000Z" }], { evidencia: "Posso cancelar?" });
  assertEquals(t.cancelar, []);
  // #556 a frase do modelo não está na conversa: a fala real do cliente ainda vale, se passar em todas as travas
  const inventada = "frase que o modelo inventou";
  const u = decide([{ texto: "quero cancelar, consegui uma carona" }], { evidencia: inventada });
  assertEquals(u.cancelar, [{ reserva_id: "r1", evidencia: "quero cancelar, consegui uma carona" }]);
  for (const falas of [
    ["Não dá pra ir cedo"],
    ["Não vou mais de manhã"],
    ["Não vou mais", "pensando bem vou"],
    ["Minha irmã não vai mais"],
    ["Se chover não vou mais"],
    ["Acho que não vou poder ir"],
    ["Posso cancelar?"],
    ["Não vou mais, passa pra sexta"],
    ["Vou despachar uma encomenda amanhã"],
    ["Pode despachar"],
    ["obrigado"],
  ]) {
    const v = decide(falas.map((texto) => ({ texto })), { evidencia: inventada });
    assertEquals(v.cancelar, [], falas.join(" / "));
    assertEquals(v.pendencias, [], "sem prova na conversa não vira pendência");
  }
  assertEquals(decide([{ texto: "Não vou mais" }], { evidencia: inventada, quantidade: 2 }).cancelar, [], "só uma de duas");
});

Deno.test("#548 quantidade: 'mais 1 vaga' ou outro trecho não soma na reserva existente", async () => {
  const { outroPedidoNaProva } = await import("./revisaoPura.ts");
  const volta = { ...base, direcao: "volta" as const, ponto: "cantanhede", embarque: "Miranda", desembarque: "São Luís", bairro: null };
  assertEquals(outroPedidoNaProva("quero mais 1 vaga de Miranda pro Entroncamento", volta), true);
  assertEquals(outroPedidoNaProva("Mais uma passagem por favor", volta), true);
  assertEquals(outroPedidoNaProva("são 2 de Miranda pro Entroncamento", volta), true);
  assertEquals(outroPedidoNaProva("são 2 de Miranda pra São Luís", volta), false);
  assertEquals(outroPedidoNaProva("na verdade são 2 pessoas", volta), false);
  const conversaV = "[22/11 10:00] CLIENTE: quero mais 1 vaga de Miranda pro Entroncamento";
  const achados = achadosValidos([
    { reserva_id: "r1", campo: "quantidade", valor_atual: "1", valor_correto: "2", evidencia: "quero mais 1 vaga de Miranda pro Entroncamento", certeza: "alta" },
  ]);
  const r = decidirRevisao(achados, { reservas: [volta], conversa: conversaV, hoje: "2026-11-12", pontos });
  assertEquals(r.correcoes, []);
  assertEquals(r.pendencias.length, 1);
  // a correção de quantidade de sempre continua sozinha
  assertEquals(decidirRevisao(achadosValidos([
    { reserva_id: "r1", campo: "quantidade", valor_atual: "1", valor_correto: "2", evidencia: "na verdade são 2 pessoas", certeza: "alta" },
  ]), ctx).correcoes[0].quantidade, 2);
});

Deno.test("#548 reserva do bot indevida com prova literal vai para a faixa vermelha", async () => {
  const { observacaoDeReservaIndevida } = await import("./revisaoPura.ts");
  const conversaI = "[22/11 10:00] CLIENTE: só queria saber o horário\n[22/11 10:05] BOT: Agendado";
  const obs = 'A reserva parece indevida: o cliente não pediu passagem, só perguntou "só queria saber o horário".';
  assertEquals(observacaoDeReservaIndevida(obs, [base], conversaI), true);
  // sem trecho literal, trecho que não está na conversa, ou reserva da equipe: segue observação comum
  assertEquals(observacaoDeReservaIndevida("A reserva parece indevida.", [base], conversaI), false);
  assertEquals(observacaoDeReservaIndevida('Reserva por engano: "quero ir sexta"', [base], conversaI), false);
  assertEquals(observacaoDeReservaIndevida(obs, [{ ...base, criada_pelo_bot: false }], conversaI), false);
  assertEquals(observacaoDeReservaIndevida('Pedido sem reserva: "só queria saber o horário"', [base], conversaI), false);
  assertEquals(observacaoDeReservaIndevida(null, [base], conversaI), false);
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

Deno.test("#564: mudança só no desembarque não avisa o cliente; dia, embarque ou quantidade avisam", async () => {
  const { mudaOQueOClienteVe } = await import("./revisaoPura.ts");
  const { assertEquals } = await import("jsr:@std/assert");
  assertEquals(mudaOQueOClienteVe({ reserva_id: "r", desembarque: "Cohatrac", motivos: [] }), false);
  assertEquals(mudaOQueOClienteVe({ reserva_id: "r", desembarque: "Cohatrac", embarque: "Rua 2", motivos: [] }), true);
  assertEquals(mudaOQueOClienteVe({ reserva_id: "r", data: "2026-12-01", motivos: [] }), true);
  assertEquals(mudaOQueOClienteVe({ reserva_id: "r", quantidade: 2, motivos: [] }), true);
});

Deno.test("#579: cadastro sem nome — o nome que o cliente escreveu é gravado sozinho", async () => {
  const { nomeParaOCadastro } = await import("./revisaoPura.ts");
  const achado = (valor: string, certeza: "alta" | "media" | "baixa" = "media") => ({
    reserva_id: "r1", campo: "nome" as const, valor_atual: null, valor_correto: valor, evidencia: `${valor} meu nome`,
    quem_errou: "desconhecido" as const, certeza, explicacao: "",
  });
  const falas = [{ quem: "cliente" as const, texto: "Ana Teste meu nome", em: "2026-11-30T12:00:00Z" }];
  assertEquals(nomeParaOCadastro([achado("Ana Teste")], { nomeAtual: null, falas })?.nome, "Ana Teste");
  assertEquals(nomeParaOCadastro([achado("Ana Teste")], { nomeAtual: "", falas })?.resolvidos.length, 1);
  // já tem nome, certeza baixa, nome que não está numa fala do cliente, dois nomes, endereço: fica com a equipe
  assertEquals(nomeParaOCadastro([achado("Ana Teste")], { nomeAtual: "Maria", falas }), null);
  assertEquals(nomeParaOCadastro([achado("Ana Teste", "baixa")], { nomeAtual: null, falas }), null);
  assertEquals(nomeParaOCadastro([achado("Joana Teste")], { nomeAtual: null, falas }), null);
  assertEquals(nomeParaOCadastro([achado("Ana Teste")], { nomeAtual: null, falas: [{ ...falas[0], quem: "equipe" as const }] }), null);
  const casal = [{ quem: "cliente" as const, texto: "Ana e Beto", em: falas[0].em }];
  assertEquals(nomeParaOCadastro([achado("Ana e Beto")], { nomeAtual: null, falas: casal }), null);
  assertEquals(nomeParaOCadastro([achado("Ana Teste"), achado("Beto")], { nomeAtual: null, falas }), null);
  const rua = [{ quem: "cliente" as const, texto: "Rua do Sol", em: falas[0].em }];
  assertEquals(nomeParaOCadastro([achado("Rua do Sol")], { nomeAtual: null, falas: rua }), null);
});

Deno.test("#583: nome de outra pessoa não vai para o cadastro do telefone", async () => {
  const { nomeParaOCadastro } = await import("./revisaoPura.ts");
  const achado = {
    reserva_id: "r1", campo: "nome" as const, valor_atual: null, valor_correto: "Ana Teste", evidencia: "pra minha mãe Ana Teste",
    quem_errou: "desconhecido" as const, certeza: "alta" as const, explicacao: "",
  };
  const falas = [{ quem: "cliente" as const, texto: "uma passagem pra minha mãe Ana Teste", em: "2026-11-30T12:00:00Z" }];
  assertEquals(nomeParaOCadastro([achado], { nomeAtual: null, falas }), null);
  const dela = [{ ...falas[0], texto: "meu nome é Ana Teste" }];
  assertEquals(nomeParaOCadastro([achado], { nomeAtual: null, falas: dela })?.nome, "Ana Teste");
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
