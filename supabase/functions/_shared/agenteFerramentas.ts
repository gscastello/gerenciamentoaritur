// supabase/functions/_shared/agenteFerramentas.ts
//
// O que o atendente de IA pode CONSULTAR e FAZER no app. Duas regras:
//
//   1) Tudo que ele diz sobre vaga, preço, horário, reserva ou pagamento vem do
//      resultado de uma ferramenta (lido do banco agora) — e a trava de números
//      (botGuard) confere isso na resposta. O preço unitário nunca é digitado
//      pelo modelo: sai da tabela do sistema.
//   2) Ferramentas de cliente só enxergam o PRÓPRIO cliente da conversa (pelo
//      telefone). Nada de dados de outros passageiros; reserva alheia é recusada.
//
// As ações passam pelo whatsappService (modo humano, modo sombra, auditoria e as
// mesmas RPCs de sempre — a capacidade continua decidida pelo banco).
//
// Prova (etapa 2 do bot autônomo, issue #501): com `ctx.prova`, NADA é gravado nem enviado
// (reserva, remarcar, cancelar, espera, avisar, chamar a equipe): o que ele faria vai para
// `ctx.prova.acoes`. Cadastro, reservas e costume do cliente ficam como estavam antes da conversa.

import { povoadoDoCaminho } from "./grafia.ts";
import { chaveDaReservaDoAgente, retornoJaTemReserva } from "./chaveDaReserva.ts";
import {
  andamentoPeloHorario,
  areaDoDesembarque,
  bairroDaTabela,
  bairroPorApelido,
  bairroParecido,
  calcularTotal,
  costumeParaFerramenta,
  cronogramaValido,
  nomeDeveSerCompletado,
  type PedidoValidado,
  precoDoLocalDeOutros,
  trechoDoPedido,
  validarPedidoDeReserva,
  regraDoTrecho,
  trechoPrecisaDeConfirmacao,
  precoDoBairroCadastrado,
  comoCobrarAVolta,
  perguntaSemResposta,
  diaPorExtenso,
  pontosDoDia,
  bairroDeFonteIncerta,
} from "./agentePuro.ts";
import { detalhesDaAlteracao, lugaresAMais, montarAlteracao, mudaOValor, type ReservaAtual } from "./alteracaoPura.ts";
import { resolverBairro } from "./bairroResolver.ts";
import { getBotContext } from "./botContext.ts";
import { ehPostoCarone, horaCivil, type LugarNasCidades, lugarDeOutraCidade, PONTO_POSTO_CARONE, telefoneDoPassageiro } from "./rascunhoPuro.ts";
import { conferirCancelamento, conferirQualReserva, perguntaDoBairro, trechoDoPedidoAtual, bairroRepetidoPeloCliente, conferirBairro, conferirOutroEmBairro, PERGUNTA_QUE_LIBERA, soFlagsPerguntadas, telefoneNaConversa, cidadeDeCostumeDaVolta, conferirComProva, conferirUmaReservaPorEndereco, conferirPedidoDoAtendente, conferirMudancaDoAtendente, conferirReservaCitada, diasAindaSemReserva, type PedidoAConferir } from "./conferenciaDoAtendente.ts";
import { variantesTelefone } from "./telefone.ts";
import { type Feito, type ItemDoPedido, itensAnotados, oQueFalta, temSim } from "./pedidoPuro.ts";
import { carregarPedido } from "./pedidoDoAtendente.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { cabeEmPe, lugaresContraOSentido, trechoCurto } from "./ladoDaRota.ts";
import { montarLados, type PedidoLidoEmSombra } from "./conferenciaSombraPura.ts";
import { conferirSentido } from "./sentidoConferidoPura.ts";
import { equivalencias, retratoDoDia } from "./conferenciaSombraRun.ts";
import { conferirLugar } from "./lugarConhecidoPura.ts";
import { reservaIrma } from "./reservaIrmaPura.ts";
import { completarLugares } from "./lugaresDoPedido.ts";
import { whatsappService, WhatsappServiceError } from "./whatsappService.ts";
import { type AcaoDaProva, criadoAntes } from "./provaPura.ts";

/** Prova do atendente com uma conversa real (issue #501): nada é gravado; o que ele faria fica aqui. */
export type ProvaDoAtendente = {
  /** cadastro, reservas e costume só como estavam antes deste instante (ISO) */
  antesDe: string;
  /** a hora do turno na conversa real */
  agora: Date;
  turno: number;
  acoes: AcaoDaProva[];
};

export type ContextoDoAgente = {
  conversationId: string;
  telefone: string;
  /** id da mensagem do cliente que está sendo respondida (idempotência das gravações) */
  mensagemId: number;
  /** YYYY-MM-DD de hoje em São Luís */
  hoje: string;
  /** o que já foi gravado/alterado neste turno */
  escrita: { criou: boolean; alterou: boolean; cancelou: boolean; esperou: boolean };
  /** quais reservas foram gravadas, e o que o modelo anotou do pedido (issue #672) */
  feitos?: Feito[];
  anotado?: { itens: ItemDoPedido[]; desistiu: boolean };
  /** o que ainda espera o sim do cliente: no fim do turno vai o resumo montado pelo sistema (issue #674) */
  aResumir?: { item: ItemDoPedido; preco: number | null; ponto: string | null }[];
  consultouReservas: boolean;
  transferiu: boolean;
  /** a dúvida que o bot não soube responder (vai para a lista do painel), se foi falta de conhecimento */
  perguntaSemResposta?: string | null;
  silencio: boolean;
  /** parar tudo: a conversa passou para atendimento humano durante o turno */
  parar: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: linhas do banco
  clienteCache?: { valor: any | null };
  // biome-ignore lint/suspicious/noExplicitAny: linhas do banco
  reservasCache?: any[];
  /** prova com uma conversa real: nada é gravado nem enviado (issue #501) */
  prova?: ProvaDoAtendente;
  /** perguntas que o código mandou fazer neste turno: liberam a flag no turno seguinte */
  perguntasDoCodigo?: string[];
  /** só o simulador: não há IA para citar as frases (mede o teto do que as outras conferências deixam gravar) */
  semProvaPorCampo?: boolean;
  /** as falas do pedido (cliente e atendente/equipe), mais antigas primeiro: a conferência antes de gravar (issue #649) */
  conversa: { quem: string; texto: string; em: string }[];
};

type Ferramenta = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

const DATA = { type: "string", description: "Data no formato AAAA-MM-DD (use o calendário do prompt)." };
const DIRECAO = { type: "string", enum: ["ida", "volta"], description: "ida = São Luís → Pirapemas/Cantanhede; volta = o sentido contrário." };

const CITACAO = {
  type: "object",
  properties: {
    frase: { type: "string", description: "Trecho da mensagem do CLIENTE que sustenta este campo, copiado como ele escreveu." },
    pergunta: { type: "string", description: "Se a frase é a resposta a uma pergunta ou resumo da empresa ('sim', 'isso', 'duas'), copie essa pergunta." },
  },
  required: ["frase"],
};
const PROVAS = {
  type: "object",
  description: "A prova de cada campo que será gravado (na alteração, só dos que mudam). Nunca invente nem parafraseie: sem frase do cliente, pergunte a ele.",
  properties: { dia: CITACAO, sentido: CITACAO, quantidade: CITACAO, embarque: CITACAO, desembarque: CITACAO },
};
const CONTEXTO = {
  type: "array",
  description: "Trechos do cliente que você leu e NÃO usou no pedido (história, outra pessoa, outro pedido). Lista vazia se não houver.",
  items: {
    type: "object",
    properties: {
      tipo: { type: "string", enum: ["compromisso", "parente", "motivo", "endereco_de_outro", "outro_pedido", "historia"] },
      trecho: { type: "string" },
    },
    required: ["tipo", "trecho"],
  },
};

export const FERRAMENTAS: Ferramenta[] = [
  {
    name: "consultar_viagem",
    description:
      "Consulta no app a viagem de uma data e direção: capacidade, passageiros e VAGAS DISPONÍVEIS agora. Use sempre que o cliente perguntar de vaga ou lotação e antes de oferecer reserva. Para saber se a van já saiu ou onde está, use andamento_da_viagem.",
    input_schema: {
      type: "object",
      properties: {
        data: DATA,
        direcao: DIRECAO,
        sobe_em: { type: "string", description: "onde o cliente disse que sobe (rua, bairro, ponto ou cidade); vazio se não disse" },
        desce_em: { type: "string", description: "onde o cliente disse que desce ou para onde vai; vazio se não disse" },
      },
      required: ["data", "direcao", "sobe_em", "desce_em"],
    },
  },
  {
    name: "andamento_da_viagem",
    description:
      "Estimativa do andamento pelo horário: confere se o cliente tem reserva e devolve a janela de embarque do lugar dele e a situação agora (ainda não saiu, em rota a caminho, em rota passando, passou do previsto). Também traz o contato do motorista. Use quando perguntarem se já saiu, se está chegando, onde estamos ou que horas passa num lugar.",
    input_schema: {
      type: "object",
      properties: {
        direcao: DIRECAO,
        lugar: { type: "string", description: "Cidade ou ponto que o cliente citou, se ele não tiver reserva ou falar de outro lugar." },
      },
    },
  },
  {
    name: "listar_pontos_e_precos",
    description:
      "Lista os pontos de embarque de uma direção com horário, preço da passagem (ou 'por bairro'), janela de embarque, e a tabela de preço da busca em casa por bairro. Use para responder valor, horário e onde embarcar.",
    input_schema: { type: "object", properties: { direcao: DIRECAO }, required: ["direcao"] },
  },
  {
    name: "calcular_valor",
    description:
      "Calcula o valor de um pedido comparando onde o cliente sobe e onde desce: tabela de trechos, senão preço do ponto ou do bairro, × quantidade. Use antes de falar um valor ao cliente; nunca faça a conta de cabeça. Se voltar TRECHO_SEM_VALOR, não diga valor: chame o atendente.",
    input_schema: {
      type: "object",
      properties: {
        direcao: DIRECAO,
        ponto: { type: "string", description: "Código ou nome do ponto de embarque (ex.: rodoviaria, busca)." },
        bairro: { type: "string", description: "Bairro, só para busca em casa." },
        endereco_embarque: { type: "string", description: "Rua ou cidade de onde ele sai, se disse." },
        desembarque: { type: "string", description: "Onde o cliente vai descer, se disse (a cidade basta). Sem ele, vale o valor do ponto." },
        quantidade: { type: "integer", description: "Número de passagens (1 se ele não disse)." },
      },
      required: ["direcao", "ponto", "quantidade"],
    },
  },
  {
    name: "ver_minhas_reservas",
    description:
      "Mostra as reservas ativas DESTE cliente (data, direção, ponto, quantidade, status, valor, pagamento) e se ele já está cadastrado. Use para 'minha reserva está confirmada?', 'já paguei?', cancelar/remarcar, ou antes de criar uma reserva para não duplicar.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "endereco_de_costume",
    description:
      "Devolve o endereço de costume DESTE cliente por sentido (ponto de embarque, bairro, rua/referência e desembarque que ele sempre usa — fixado pela equipe ou visto no histórico) e o sentido provável da próxima viagem. Use quando um cliente quiser passagem (principalmente se já viajou antes) para propor o pedido pronto em vez de perguntar tudo de novo. Não traz valor.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "onde_fica",
    description:
      "Diz onde fica um lugar de Pirapemas ou Cantanhede que o cliente citou para embarcar na Volta (rua, ponto de referência como bar, padaria, hospital, posto, 'casa de fulano', povoado): em qual cidade aparece, em quantas reservas e a rua que costuma vir junto. Use quando ele der só uma referência ou uma rua que existe nas duas cidades, para confirmar com ele. Não decide a cidade.",
    input_schema: {
      type: "object",
      properties: { lugar: { type: "string", description: "O endereço ou a referência como o cliente escreveu." } },
      required: ["lugar"],
    },
  },
  {
    name: "criar_reserva",
    description:
      "Cria a reserva do cliente no app. Só chame depois de: (1) ter o essencial (dia, sentido, onde ele embarca — na busca em casa, o endereço ou o bairro — e quantas passagens, 1 se ele não disse), (2) ter consultado a viagem (há vaga) e o valor, (3) o cliente ter dito sim ao resumo (cliente_confirmou=true). Antes do sim, chame com cliente_confirmou=false: o sistema manda o resumo ao cliente. Nome e onde ele desce são complementares: sem eles a reserva sai, e o resultado diz o que pedir depois. O preço e a vaga são conferidos pelo sistema. Trajeto fora da área padrão vira 'pendente' para a equipe confirmar. Encomenda NÃO é criada aqui (use chamar_atendente).",
    input_schema: {
      type: "object",
      properties: {
        data: DATA,
        direcao: DIRECAO,
        ponto: { type: "string", description: "Código ou nome do ponto de embarque." },
        quantidade: { type: "integer" },
        nome_cliente: { type: "string", description: "O nome que o cliente ESCREVEU na conversa, mesmo que só o primeiro (cliente ainda não cadastrado). Nunca o nome do perfil do WhatsApp. Opcional." },
        bairro: { type: "string", description: "Bairro (busca em casa)." },
        endereco_embarque: { type: "string", description: "Rua/ponto de referência onde buscar, ou detalhe do local de embarque." },
        desembarque: { type: "string", description: "Onde ele desce: a cidade (São Luís, Pirapemas, Cantanhede ou cidade do caminho) e, se ele disse, o lugar. Opcional." },
        enderecos_dos_passageiros: { type: "array", items: { type: "string" }, description: "Obrigatório quando quantidade >= 2 e há endereco_embarque: UM item por passageiro (o tamanho da lista é igual à quantidade), o endereço de embarque que o cliente escreveu para cada um; repita o texto quando sobem no mesmo lugar. Se os endereços forem DIFERENTES, cada endereço é uma reserva (o telefone da pessoa em telefone_passageiro): chame criar_reserva uma vez por endereço." },
        forma_pagamento: { type: "string", enum: ["dinheiro", "pix", "cartao"] },
        cliente_confirmou: { type: "boolean", description: "true só se o cliente confirmou o resumo com um sim claro nesta conversa; senão false, e o sistema manda o resumo." },
        provas: PROVAS,
        contexto: CONTEXTO,
        telefone_passageiro: {
          type: "string",
          description: "Só se ele marca para OUTRA pessoa: o telefone do passageiro (do card '[contato compartilhado: …]' ou digitado).",
        },
        nome_passageiro: { type: "string", description: "Só se ele marca para OUTRA pessoa: o nome do passageiro." },
        cidade_confirmada: {
          type: "boolean",
          description: "Só depois de um CIDADE_A_CONFIRMAR: true se o cliente confirmou a cidade de embarque da Volta.",
        },
        em_pe: {
          type: "boolean",
          description: "Só depois de um SO_EM_PE: true se o cliente aceitou viajar em pé no ônibus.",
        },
        sentido_confirmado: {
          type: "boolean",
          description: "Só depois de um SENTIDO_NAO_COMBINA: true se o cliente confirmou que embarca e desce mesmo onde está no pedido.",
        },
        conferido_com_cliente: {
          type: "boolean",
          description: "Só depois de um NAO_BATE_COM_O_CLIENTE, QUANTIDADE_SEM_PROVA, PONTO_A_CONFERIR, BAIRRO_DESCONHECIDO, BAIRRO_PARECIDO ou RESERVA_PARECIDA: true se você perguntou aquele dado e o cliente confirmou o que está no pedido.",
        },
      },
      required: ["data", "direcao", "ponto", "quantidade", "cliente_confirmou", "provas", "contexto"],
    },
  },
  {
    name: "alterar_reserva",
    description:
      "Muda o que o cliente pedir numa reserva DELE (use o reserva_id de ver_minhas_reservas): dia, sentido, ponto, bairro, endereço, desembarque, quantidade de passagens (para mais ou para menos), forma de pagamento ou nome. Mande só o que muda; o resto fica como está. O sistema confere vaga, cidade, sentido e valor. Só depois do 'sim' do cliente. Nunca cancele e crie de novo para mudar uma reserva.",
    input_schema: {
      type: "object",
      properties: {
        reserva_id: { type: "string" },
        nova_data: DATA,
        nova_direcao: DIRECAO,
        novo_ponto: { type: "string", description: "Código ou nome do novo ponto de embarque (na Volta, a cidade)." },
        novo_bairro: { type: "string", description: "Bairro novo da busca em casa." },
        novo_endereco: { type: "string", description: "Rua, referência ou local novo de embarque." },
        novo_desembarque: { type: "string", description: "Onde ele desce agora." },
        nova_quantidade: { type: "integer", description: "Total de passagens que fica na reserva (não a diferença)." },
        enderecos_dos_passageiros: { type: "array", items: { type: "string" }, description: "Obrigatório quando a quantidade aumenta para 2 ou mais e a reserva tem endereço de embarque: UM item por passageiro (o total da reserva), repetindo o texto quando sobem no mesmo lugar." },
        nova_forma_pagamento: { type: "string", enum: ["dinheiro", "pix", "cartao"] },
        novo_nome: { type: "string", description: "Só se o cliente corrigiu ou completou o nome do passageiro desta reserva." },
        cliente_confirmou: { type: "boolean" },
        provas: PROVAS,
        contexto: CONTEXTO,
        cidade_confirmada: { type: "boolean", description: "Só depois de um CIDADE_A_CONFIRMAR, se o cliente confirmou a cidade." },
        sentido_confirmado: { type: "boolean", description: "Só depois de um SENTIDO_NAO_COMBINA ou SENTIDO_A_CONFIRMAR, se o cliente respondeu e confirmou o sentido." },
        conferido_com_cliente: { type: "boolean", description: "Só depois de um NAO_BATE_COM_O_CLIENTE, QUANTIDADE_SEM_PROVA, BAIRRO_DESCONHECIDO, BAIRRO_PARECIDO, PONTO_A_CONFERIR ou UMA_RESERVA_POR_ENDERECO: true se você perguntou e o cliente confirmou o que está no pedido." },
      },
      required: ["reserva_id", "cliente_confirmou", "provas", "contexto"],
    },
  },
  {
    name: "cancelar_reserva",
    description: "Cancela a reserva INTEIRA deste cliente (use o reserva_id de ver_minhas_reservas); para tirar só parte das passagens use alterar_reserva. Só depois do 'sim' do cliente.",
    input_schema: {
      type: "object",
      properties: {
        reserva_id: { type: "string" },
        evidencia: { type: "string", description: "A frase do CLIENTE em que ele desiste (ou a resposta dele à sua pergunta), copiada como ele escreveu." },
        cliente_confirmou: { type: "boolean" },
      },
      required: ["reserva_id", "evidencia", "cliente_confirmou"],
    },
  },
  {
    name: "entrar_na_lista_de_espera",
    description: "Coloca o cliente na lista de espera de uma viagem lotada (não ocupa vaga; a equipe avisa quando abrir).",
    input_schema: {
      type: "object",
      properties: {
        data: DATA,
        direcao: DIRECAO,
        quantidade: { type: "integer" },
        nome_cliente: { type: "string", description: "Se ainda não cadastrado." },
      },
      required: ["data", "direcao", "quantidade"],
    },
  },
  {
    name: "avisar_equipe",
    description:
      "Deixa um recado na aba Pendências para a equipe SEM tirar você da conversa (ex.: cliente pediu para ser avisado de desistência, informação que a equipe precisa conferir).",
    input_schema: {
      type: "object",
      properties: { assunto: { type: "string" }, detalhe: { type: "string" } },
      required: ["assunto", "detalhe"],
    },
  },
  {
    name: "chamar_atendente",
    description:
      "Passa a conversa para uma pessoa da equipe (você deixa de responder). Use para: encomenda/frete (reúna item, quem entrega e quem recebe, endereço — e NUNCA fale valor), reclamação, pedido de reembolso, negociação de preço, mais de 10 passagens, trajeto que você não sabe resolver, localização em tempo real da van que o app não mostra, ou quando o cliente pedir uma pessoa. Depois de chamar, avise o cliente em uma frase.",
    input_schema: {
      type: "object",
      properties: {
        motivo: { type: "string", description: "Em poucas palavras." },
        resumo_para_equipe: { type: "string", description: "O que já se sabe: quem é, o que quer, o que falta." },
        pergunta_sem_resposta: {
          type: "string",
          description:
            "SÓ quando você não soube responder por falta de informação (nem nas ferramentas, nem nas INFORMAÇÕES): a dúvida do cliente, curta e nas palavras dele, para a equipe cadastrar a resposta. Deixe vazio quando transferiu por regra (encomenda, reclamação, reembolso, negociação, mais de 10 passagens, pedido de pessoa, localização em tempo real).",
        },
      },
      required: ["motivo", "resumo_para_equipe"],
    },
  },
  {
    name: "anotar_pedido",
    description:
      "Guarda o que este cliente está pedindo, para não se perder nem perguntar de novo. Sempre que ele pedir, completar, corrigir ou desistir de uma reserva, alteração, cancelamento ou encomenda e ainda não estiver gravado, chame na MESMA resposta em que escreve a mensagem para ele. Mande a lista completa dos pedidos ainda não gravados (copie o que já está em PEDIDO EM ANDAMENTO e aplique o que ele disse de novo, que sempre vale sobre o anotado). Só o que o cliente disse; não invente. Não grava reserva.",
    input_schema: {
      type: "object",
      properties: {
        itens: {
          type: "array",
          items: {
            type: "object",
            properties: {
              acao: { type: "string", enum: ["criar", "alterar", "cancelar"] },
              reservation_id: { type: "string", description: "A reserva que se altera ou cancela." },
              trip_date: DATA,
              direction: DIRECAO,
              quantity: { type: "integer" },
              route_point_code: { type: "string", description: "Ponto de embarque." },
              pickup_neighborhood: { type: "string" },
              pickup_detail: { type: "string" },
              dropoff_location: { type: "string" },
              type: { type: "string", enum: ["passagem", "encomenda"] },
            },
            required: ["acao"],
          },
        },
        desistiu: { type: "boolean", description: "true se o cliente desistiu do que estava pedindo antes de gravar." },
      },
      required: ["itens"],
    },
  },
  {
    name: "nao_responder",
    description:
      "Use quando a última mensagem do cliente não pede resposta (só um 'ok', 'obrigado', 👍, uma figurinha ou o encerramento da conversa).",
    input_schema: { type: "object", properties: { motivo: { type: "string" } }, required: ["motivo"] },
  },
];

const semAcento = (s?: string | null) =>
  (s ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

const hhmm = (t?: string | null) => (t ? String(t).slice(0, 5) : null);

const fmtHora = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Fortaleza",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// biome-ignore lint/suspicious/noExplicitAny: linhas do banco
type Linha = any;

/** Na prova, o cliente cadastrado depois da conversa ainda era cliente novo. */
export async function clienteAntesDe(telefone: string, antesDe: string | null | undefined): Promise<Linha | null> {
  const cliente = await whatsappService.identifyCustomer(telefone);
  if (cliente && antesDe && !criadoAntes(cliente.created_at, antesDe)) return null;
  return cliente;
}

async function clienteDaConversa(ctx: ContextoDoAgente): Promise<Linha | null> {
  if (!ctx.clienteCache) ctx.clienteCache = { valor: await clienteAntesDe(ctx.telefone, ctx.prova?.antesDe) };
  return ctx.clienteCache.valor;
}

/** Na prova, as reservas como estavam: as canceladas ou viajadas depois ainda valiam (issue #524). */
async function reservasComoEram(customerId: string, prova: ProvaDoAtendente): Promise<Linha[]> {
  const { data } = await supabaseAdmin
    .from("reservations")
    .select("id, status, quantity, total_price, dropoff_location, pickup_neighborhood, pickup_detail, created_at, trip:trips(trip_date, direction), route_point:route_points(code, name)")
    .eq("customer_id", customerId)
    .is("deleted_at", null)
    .lt("created_at", prova.antesDe)
    .order("created_at", { ascending: false })
    .limit(30);
  const linhas = (data ?? []) as Linha[];
  const canceladas = linhas.filter((r) => r.status === "cancelada").map((r) => r.id);
  const canceladasAntes = new Set<string>();
  if (canceladas.length) {
    const { data: logs } = await supabaseAdmin
      .from("audit_logs")
      .select("entity_id, after_data")
      .eq("entity_table", "reservations")
      .in("entity_id", canceladas)
      .lt("performed_at", prova.antesDe);
    for (const l of (logs ?? []) as Linha[]) if (l.after_data?.status === "cancelada") canceladasAntes.add(l.entity_id);
  }
  return linhas
    .filter((r) => !canceladasAntes.has(r.id))
    .map((r) => ({ ...r, status: ["confirmada", "pendente", "espera"].includes(r.status) ? r.status : "confirmada" }));
}

/** Reservas ativas do cliente; na prova, as de antes da conversa mais as que a própria prova "criou". */
async function reservasDeUmCliente(cliente: Linha | null, prova: ProvaDoAtendente | undefined, daConversa: boolean): Promise<Linha[]> {
  if (!prova) return cliente ? ((await whatsappService.listCustomerReservations(cliente.id)) ?? []) : [];
  const antes = cliente ? await reservasComoEram(cliente.id, prova) : [];
  if (!daConversa) return antes;
  const daProva = prova.acoes.flatMap((a) =>
    a.tipo === "criar" && !a.cancelada
      ? [{
          id: a.id,
          status: a.status,
          quantity: a.quantity,
          total_price: a.unit_price == null ? null : a.unit_price * a.quantity,
          unit_price: a.unit_price,
          dropoff_location: a.dropoff_location,
          pickup_neighborhood: a.pickup_neighborhood,
          pickup_detail: a.pickup_detail,
          trip: { trip_date: a.trip_date, direction: a.direction },
          route_point: { code: a.route_point_code, name: a.route_point_name ?? a.route_point_code },
        }]
      : [],
  );
  return [...daProva, ...antes];
}

async function reservasDoCliente(ctx: ContextoDoAgente, recarregar = false): Promise<Linha[]> {
  if (ctx.reservasCache && !recarregar) return ctx.reservasCache;
  const cliente = await clienteDaConversa(ctx);
  ctx.reservasCache = await reservasDeUmCliente(cliente, ctx.prova, true);
  return ctx.reservasCache;
}

/** Passageiros fora das vagas (extras e em pé) já confirmados na viagem; na falha, conta como cheio. */
async function foraDasVagas(tripId: string | null | undefined): Promise<number> {
  if (!tripId) return 0;
  const { data, error } = await supabaseAdmin
    .from("reservations")
    .select("quantity")
    .eq("trip_id", tripId)
    .is("deleted_at", null)
    .in("status", ["confirmada", "pendente", "embarcado"])
    .eq("extra_data->>fora_lotacao", "true");
  return error ? Number.POSITIVE_INFINITY : ((data ?? []) as Linha[]).reduce((n, r) => n + Number(r.quantity ?? 1), 0);
}

/**
 * Vagas na prova: a lotação de HOJE já conta as reservas feitas depois da conversa (inclusive a do
 * próprio caso). Devolve as vagas como eram: os passageiros de reservas criadas depois saem da conta.
 * Cancelamento feito depois não volta (fica mais cheio, nunca mais vazio do que era).
 */
async function disponibilidade(data: string, direcao: "ida" | "volta", prova: ProvaDoAtendente | undefined) {
  const disp = await whatsappService.checkAvailability(data, direcao);
  if (!prova || !disp.trip_id || disp.available == null) return disp;
  const { data: depois } = await supabaseAdmin
    .from("reservations")
    .select("id, reservation_passengers(status)")
    .eq("trip_id", disp.trip_id)
    .is("deleted_at", null)
    .gte("created_at", prova.antesDe);
  const devolver = ((depois ?? []) as Linha[]).reduce(
    (n, r) => n + ((r.reservation_passengers ?? []) as Linha[]).filter((p) => ["confirmado", "embarcado"].includes(p.status)).length,
    0,
  );
  return { ...disp, occupied: Math.max(0, Number(disp.occupied ?? 0) - devolver), available: Number(disp.available) + devolver };
}

function anotarNaProva(ctx: ContextoDoAgente, acao: AcaoDaProva) {
  ctx.prova?.acoes.push(acao);
}

/** Acha o ponto por código ou nome (sem acento); devolve null se não existir naquela direção. */
export function acharPonto(pontos: Linha[], texto: unknown): Linha | null {
  const t = semAcento(String(texto ?? ""));
  if (!t) return null;
  return (
    pontos.find((p) => semAcento(p.code) === t) ??
    pontos.find((p) => semAcento(p.name) === t) ??
    pontos.find((p) => semAcento(p.name).includes(t) || t.includes(semAcento(p.name))) ??
    null
  );
}

const resumoDosPontos = (pontos: Linha[]) =>
  pontos.map((p) => ({ codigo: p.code, nome: p.name, horario: hhmm(p.base_time) }));

/**
 * Preço unitário de um ponto: tabela do ponto, ou do bairro na busca em casa. Em Outros, o
 * local citado pode ter preço próprio (aeroporto, issue #263) — nunca "retorno do aeroporto".
 */
async function precoUnitario(
  ponto: Linha,
  bairro: string | null,
  endereco: string | null = null,
): Promise<{ ok: true; preco: number; incerto?: boolean } | { ok: false; erro: Record<string, unknown> }> {
  if (ponto.code === "outro") {
    const { data: locais } = await supabaseAdmin.from("boarding_spot_prices").select("local, price");
    const proprio = precoDoLocalDeOutros(endereco, locais ?? []);
    if (proprio != null) return { ok: true, preco: proprio };
  }
  if (ponto.price != null && Number(ponto.price) > 0) return { ok: true, preco: Number(ponto.price) };
  if (ponto.code === "busca") {
    if (!bairro && !endereco) {
      return { ok: false, erro: { codigo: "FALTA_BAIRRO", erro: "A busca em casa é cobrada por bairro: pergunte o bairro." } };
    }
    const { data } = await supabaseAdmin.from("neighborhood_pricing").select("neighborhood, price").order("neighborhood");
    let achado = bairro ? (bairroDaTabela(bairro, data ?? []) ?? bairroParecido(bairro, data ?? [])?.bairro ?? null) : null;
    let incerto = false;
    if (!achado) {
      // condomínio/residencial fora da tabela: memória de endereços e internet (issue #270)
      const deduzido = await resolverBairro([bairro, endereco].filter(Boolean).join(" "));
      incerto = bairroDeFonteIncerta(deduzido?.fonte);
      if (deduzido) achado = (data ?? []).find((b: Linha) => b.neighborhood === deduzido.bairro) ?? null;
    }
    if (!achado) {
      const talvez = [...new Set((await lugaresNoMapa(endereco ?? "")).flatMap((l) => l.bairros_provaveis ?? []))];
      return {
        ok: false,
        erro: {
          ...(talvez.length && { talvez_no_mapa: talvez, dica: "Palpite do mapa: PERGUNTE se é um desses bairros; não assuma." }),
          codigo: "BAIRRO_NAO_ATENDIDO",
          erro: bairro
            ? `O bairro "${bairro}" não está na tabela de busca em casa. Se for um bairro da lista com outro nome, use o nome exato; senão chame o atendente.`
            : "Não deu para saber o bairro pelo endereço: pergunte o bairro.",
          bairros_da_tabela: (data ?? []).map((b: Linha) => b.neighborhood),
        },
      };
    }
    // bairro cadastrado sem preço (issue #330): o dono preenche depois — nunca vira R$ 0
    const preco = precoDoBairroCadastrado(achado);
    return preco.ok && incerto ? { ...preco, incerto } : preco;
  }
  return {
    ok: false,
    erro: { codigo: "SEM_PRECO_NA_TABELA", erro: "Este ponto não tem preço na tabela do sistema." },
  };
}

/** Reserva feita por número de teste da equipe (issue #825): fácil de achar e cancelar (extra_data.teste_equipe). `origem` fica "agente": o banco e a trava dependem dela. */
const marcaDeTeste = () => (getBotContext()?.testeEquipe ? { teste_equipe: true } : {});

const semAcentoMinusculo = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** O valor por passagem deste pedido: compara onde sobe e onde desce e só então cai na tabela do ponto/bairro. */
export async function valorDoPedido(
  ponto: Linha,
  pedido: { bairro: string | null; endereco: string | null; desembarque: string },
): Promise<{ ok: true; preco: number; trecho?: string; incerto?: boolean } | { ok: false; erro: Record<string, unknown> }> {
  const { data: trechos } = await supabaseAdmin.from("route_fares").select("origem, destino, price");
  const trecho = trechoDoPedido([ponto.name, ponto.code, pedido.bairro, pedido.endereco], pedido.desembarque, trechos ?? []);
  if (trecho) return { ok: true, preco: Number(trecho.price), trecho: `${trecho.origem} a ${trecho.destino}` };

  // Palmeiral e Povoado Sozinho valem como Cantanhede de e para São Luís. Trecho só no interior (Volta que
  // desce lá, Ida que sobe lá) não tem valor cadastrado: quem diz é a equipe (issue #512)
  const naVolta = ponto.direction === "volta" || ["pirapemas", "cantanhede"].includes(String(ponto.code));
  const povoado = povoadoDoCaminho(naVolta ? pedido.desembarque : ponto.code === "outro" ? pedido.endereco : null, true);
  if (povoado) {
    return {
      ok: false,
      erro: { codigo: "TRECHO_SEM_VALOR", erro: `Não há valor cadastrado para esse trecho (${povoado.nome}). Não diga valor: chame o atendente.` },
    };
  }

  const cidade = await whatsappService.mencionaCidadeIntermediaria([pedido.desembarque, pedido.endereco, pedido.bairro]);
  // Campestre tem o mesmo valor de Pirapemas/Cantanhede (dono, 11/11): vale o preço do ponto
  if (cidade && semAcentoMinusculo(cidade) !== "campestre") {
    return {
      ok: false,
      erro: {
        codigo: "TRECHO_SEM_VALOR",
        erro: `Não há valor cadastrado para esse trecho (${cidade}). Não diga valor: chame o atendente.`,
      },
    };
  }
  // Volta: o valor é o do lugar onde deixamos o cliente, com a tabela da Ida (issue #349)
  if (naVolta) {
    const daVolta = await precoDaVoltaPeloDesembarque(pedido.desembarque);
    // bairro que não está na tabela: o valor do ponto é só a base, e não vale como certo (issue #525)
    if (daVolta === "sem_bairro") {
      const base = await precoUnitario(ponto, pedido.bairro, pedido.endereco);
      return base.ok ? { ...base, incerto: true } : base;
    }
    if (daVolta) return daVolta;
  }
  return precoUnitario(ponto, pedido.bairro, pedido.endereco);
}

/** Preço da Volta pelo desembarque (null = desembarque vago: fica o valor base do ponto). */
async function precoDaVoltaPeloDesembarque(
  desembarque: string,
): Promise<{ ok: true; preco: number; incerto?: boolean } | { ok: false; erro: Record<string, unknown> } | "sem_bairro" | null> {
  const como = comoCobrarAVolta(desembarque);
  if (!como) return null;
  const { data: pontosDaIda } = await supabaseAdmin
    .from("route_points")
    .select("code, name, price, direction")
    .eq("direction", "ida")
    .is("deleted_at", null);
  const daIda = (code: string) => ((pontosDaIda ?? []) as Linha[]).find((p) => p.code === code) ?? null;
  if (como.tipo === "ponto") {
    const p = daIda(como.code);
    return p && Number(p.price) > 0 ? { ok: true, preco: Number(p.price) } : null;
  }
  if (como.tipo === "outro") {
    const outro = daIda("outro");
    return outro ? precoUnitario(outro, null, desembarque) : null;
  }
  const { data } = await supabaseAdmin.from("neighborhood_pricing").select("neighborhood, price").order("neighborhood");
  let achado = bairroDaTabela(como.texto, data ?? []) ?? bairroParecido(como.texto, data ?? [])?.bairro ?? null;
  let incerto = false;
  if (!achado) {
    const deduzido = await resolverBairro(como.texto).catch(() => null);
    // a pesquisa na internet acha numa hora e não acha na outra: não mexe em valor já gravado (issue #525)
    incerto = bairroDeFonteIncerta(deduzido?.fonte);
    if (deduzido) achado = (data ?? []).find((b: Linha) => b.neighborhood === deduzido.bairro) ?? null;
  }
  // lugar que não deu para ligar a um bairro: fica o valor base (a equipe confere)
  if (!achado) return "sem_bairro";
  const preco = precoDoBairroCadastrado(achado);
  return preco.ok && incerto ? { ...preco, incerto } : preco;
}

/** O sentido sai dos lugares que a IA entendeu, não da IA (issues #629/#759): certo, errado ou não dá para provar. */
async function sentidoPelosLugares(p: PedidoLidoEmSombra) {
  const [{ data: bairros }, { data: locais }] = await Promise.all([
    supabaseAdmin.from("neighborhood_pricing").select("neighborhood"),
    supabaseAdmin.from("boarding_spot_prices").select("local"),
  ]);
  const naBase = (await lugaresNasCidades([p.endereco, p.bairro].filter(Boolean).join(" "))).length > 0;
  return conferirSentido(
    { sentido: p.direcao as "ida" | "volta" },
    montarLados(p, {
      bairros: (bairros ?? []) as { neighborhood: string }[],
      locaisDeOutros: ((locais ?? []) as { local: string }[]).map((l) => l.local),
      lugarNaBase: () => naBase,
    }),
  );
}

async function consultarViagem(args: Linha, ctx: ContextoDoAgente) {
  const data = String(args.data ?? "");
  const direcao = String(args.direcao ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || (direcao !== "ida" && direcao !== "volta")) {
    return { ok: false, erro: "informe data (AAAA-MM-DD) e direcao (ida ou volta)" };
  }
  const sentido = await sentidoPelosLugares({ direcao, endereco: String(args.sobe_em ?? ""), desembarque: String(args.desce_em ?? "") });
  if (sentido.veredito === "errado") {
    return { ok: false, erro: `pelos lugares que ele deu é ${sentido.sentidoCerto.toUpperCase()}: consulte a ${sentido.sentidoCerto}; não pergunte o sentido.` };
  }
  const disp = await disponibilidade(data, direcao, ctx.prova);
  const { data: viagem } = await supabaseAdmin
    .from("trips")
    .select("status, started_at, finished_at")
    .eq("trip_date", data)
    .eq("direction", direcao)
    .is("deleted_at", null)
    .maybeSingle();
  const { data: cfgs } = await supabaseAdmin.from("settings").select("key, value").in("key", ["trip_schedule", "monday_adjustment"]);
  const cfg = (k: string) => (cfgs ?? []).find((c: Linha) => c.key === k)?.value;
  const ajuste = cfg("monday_adjustment");
  return {
    ok: true,
    data,
    dia: diaPorExtenso(data),
    direcao,
    ...(sentido.veredito === "perguntar"
      ? { sentido_nao_provado: "se o cliente não disse Ida ou Volta nem de onde sai e para onde vai, pergunte antes de afirmar; não adivinhe" }
      : {}),
    // já com a segunda mais cedo, quando é segunda (issue #524)
    horarios_deste_dia: pontosDoDia(cronogramaValido(cfg("trip_schedule")), direcao as "ida" | "volta", data, ajuste?.active ? Number(ajuste.hours) || 0 : 0),
    viagem_cadastrada: !!disp.trip_id,
    capacidade: disp.capacity,
    passageiros_confirmados: disp.occupied,
    vagas_disponiveis: disp.available,
    passagens_extras_fora_das_vagas: disp.extras ?? 0,
    // a equipe quase nunca marca a saída no app: "agendada" não quer dizer que a van não saiu
    status_no_app: viagem?.started_at || viagem?.finished_at ? viagem.status : "sem_registro",
    saiu_as: viagem?.started_at ? fmtHora.format(new Date(viagem.started_at)) : null,
    chegou_as: viagem?.finished_at ? fmtHora.format(new Date(viagem.finished_at)) : null,
  };
}

async function andamentoDaViagem(args: Linha, ctx: ContextoDoAgente) {
  const agora = ctx.prova?.agora ?? new Date();
  ctx.consultouReservas = true;
  const cliente = await clienteDaConversa(ctx);
  const reservas = cliente ? await reservasDoCliente(ctx, true) : [];
  const pedida = args.direcao === "ida" || args.direcao === "volta" ? args.direcao : null;
  const proximas = reservas
    .filter((r) => ["confirmada", "pendente"].includes(r.status) && (r.trip?.trip_date ?? "") >= ctx.hoje)
    .filter((r) => !pedida || r.trip?.direction === pedida)
    .sort((x, y) => String(x.trip?.trip_date).localeCompare(String(y.trip?.trip_date)));
  const reserva = proximas[0] ?? null;

  const { data: cfg } = await supabaseAdmin
    .from("settings")
    .select("key, value")
    .in("key", ["trip_schedule", "monday_adjustment", "driver_contact"]);
  const valor = (k: string) => cfg?.find((c: Linha) => c.key === k)?.value;
  const segunda = valor("monday_adjustment");
  const motorista = valor("driver_contact");

  const lugar = String(args.lugar ?? "").trim() || null;
  const direcao = reserva?.trip?.direction ?? pedida ?? (fmtHora.format(agora) < "11:00" ? "ida" : "volta");
  const estimativa = andamentoPeloHorario({
    cronograma: cronogramaValido(valor("trip_schedule")),
    direcao,
    data: reserva?.trip?.trip_date ?? ctx.hoje,
    agora,
    textos: reserva
      ? [reserva.pickup_detail, reserva.pickup_neighborhood, reserva.route_point?.name, reserva.route_point?.code, lugar]
      : [lugar],
    ajusteSegundaHoras: segunda?.active ? Number(segunda.hours) || 0 : 0,
  });
  return {
    ok: true,
    tem_reserva: !!reserva,
    reserva: reserva
      ? { data: reserva.trip?.trip_date, direcao: reserva.trip?.direction, ponto: reserva.route_point?.name ?? null, status: reserva.status }
      : null,
    direcao_suposta: !reserva && !pedida,
    ...estimativa,
    contato_do_motorista: motorista?.phone ? { nome: motorista.name ?? "motorista", telefone: motorista.phone } : null,
  };
}

async function listarPontosEPrecos(args: Linha) {
  const direcao = String(args.direcao ?? "");
  if (direcao !== "ida" && direcao !== "volta") return { ok: false, erro: "direcao deve ser ida ou volta" };
  const pontos = (await whatsappService.listRoutePoints(direcao)) ?? [];
  const { data: bairros } = await supabaseAdmin.from("neighborhood_pricing").select("neighborhood, price").order("neighborhood");
  const { data: cfg } = await supabaseAdmin.from("settings").select("key, value").in("key", ["monday_adjustment"]);
  const segunda = cfg?.find((c: Linha) => c.key === "monday_adjustment")?.value;
  return {
    ok: true,
    direcao,
    pontos: pontos
      .filter((p: Linha) => p.active !== false)
      .map((p: Linha) => ({
        codigo: p.code,
        nome: p.name,
        horario: hhmm(p.base_time),
        preco_por_passagem: p.price != null ? Number(p.price) : null,
        preco_depende_do_bairro: p.price == null && p.code === "busca",
        janela_de_embarque: p.boarding_window ?? null,
        pede_detalhe_do_local: !!p.requires_detail,
      })),
    busca_em_casa_por_bairro: direcao === "ida" ? (bairros ?? []).map((b: Linha) => ({ bairro: b.neighborhood, preco: Number(b.price) })) : undefined,
    ajuste_de_segunda_feira: segunda?.active ? `a ida sai ${segunda.hours} hora(s) mais cedo às segundas` : null,
  };
}

const CODIGOS_SEM_VALOR = new Set(["BAIRRO_NAO_ATENDIDO", "BAIRRO_SEM_PRECO", "SEM_PRECO_NA_TABELA", "TRECHO_SEM_VALOR"]);
/** O lugar não está na tabela nem nos trechos: falta o valor, não o pedido (dono, 24/11 — issue #528). */
const semValorNaTabela = (erro: Record<string, unknown>) => CODIGOS_SEM_VALOR.has(String(erro.codigo ?? ""));

/** Sem valor na tabela: o atendente confirma e repassa depois; vira pendência e a conversa segue. */
function valorAConfirmar(lugar: string) {
  return {
    ok: false,
    codigo: "VALOR_A_CONFIRMAR",
    erro: `Não há valor na tabela nem nos trechos para "${lugar}". Não diga valor nem chame o atendente. Se o cliente perguntou o valor: use avisar_equipe (assunto "Confirmar valor", com o trajeto e o lugar) e diga que vai pedir para um atendente confirmar o valor e passar para ele depois. Siga com o pedido: a reserva pode ser feita sem o valor.`,
  };
}

async function calcularValor(args: Linha) {
  const direcao = String(args.direcao ?? "");
  if (direcao !== "ida" && direcao !== "volta") return { ok: false, erro: "direcao deve ser ida ou volta" };
  const pontos = (await whatsappService.listRoutePoints(direcao)) ?? [];
  const ponto = acharPonto(pontos, args.ponto);
  if (!ponto) return { ok: false, codigo: "PONTO_NAO_EXISTE", erro: "Ponto de embarque desconhecido.", pontos_validos: resumoDosPontos(pontos) };
  const quantidade = Number(args.quantidade);
  if (!Number.isInteger(quantidade) || quantidade < 1) return { ok: false, erro: "quantidade deve ser um inteiro de 1 em diante" };
  const desembarque = String(args.desembarque ?? "").trim();
  // Volta: o valor espelha a Ida pelo lugar onde ele DESCE em São Luís (dono, 23/11): sem isso não há valor
  if (direcao === "volta" && !desembarque) {
    return {
      ok: false,
      codigo: "FALTA_DESEMBARQUE",
      erro: "Na Volta o valor depende de onde ele fica em São Luís: em casa (pelo bairro), Retorno, Rodoviária, BR, Posto Carone ou aeroporto. Pergunte onde ele desce e chame de novo.",
    };
  }
  const preco = await valorDoPedido(ponto, {
    bairro: String(args.bairro ?? "").trim() || null,
    endereco: String(args.endereco_embarque ?? "").trim() || null,
    desembarque,
  });
  if (!preco.ok) {
    // busca em casa só com a rua e sem achar o bairro: primeiro pergunta o bairro
    const faltaBairro = preco.erro.codigo === "BAIRRO_NAO_ATENDIDO" && !String(args.bairro ?? "").trim();
    return semValorNaTabela(preco.erro) && !faltaBairro ? { ...preco.erro, ...valorAConfirmar([args.bairro, args.endereco_embarque, desembarque].filter(Boolean).join(", ")) } : { ok: false, ...preco.erro };
  }
  if (preco.incerto) return valorAConfirmar(desembarque);
  return {
    ok: true,
    ponto: ponto.name,
    trecho: preco.trecho ?? null,
    preco_por_passagem: preco.preco,
    quantidade,
    total: calcularTotal(preco.preco, quantidade),
    ...(desembarque ? {} : { observacao: "Valor do embarque, sem saber onde ele desce. Se descer numa cidade do caminho, o valor pode mudar." }),
  };
}

async function verMinhasReservas(ctx: ContextoDoAgente) {
  ctx.consultouReservas = true;
  const cliente = await clienteDaConversa(ctx);
  const reservas = await reservasDoCliente(ctx, true);
  if (!cliente && !reservas.length) return { ok: true, cliente_cadastrado: false, reservas: [] };
  const saida = [];
  for (const r of reservas.slice(0, 10)) {
    const pgtos = (await whatsappService.checkPaymentStatus(r.id).catch(() => [])) ?? [];
    saida.push({
      reserva_id: r.id,
      data: r.trip?.trip_date ?? null,
      direcao: r.trip?.direction ?? null,
      ponto: r.route_point?.name ?? null,
      quantidade: r.quantity,
      status: r.status,
      valor_total: r.total_price != null ? Number(r.total_price) : null,
      desembarque: r.dropoff_location ?? null,
      pagamento: pgtos[0] ? { forma: pgtos[0].method, status: pgtos[0].status, comprovante_recebido: !!pgtos[0].proof_received } : null,
    });
  }
  return { ok: true, cliente_cadastrado: !!cliente, nome_cadastrado: cliente?.name ?? null, reservas: saida };
}

async function enderecoDeCostume(ctx: ContextoDoAgente) {
  const cliente = await clienteDaConversa(ctx);
  if (!cliente) return { ok: true, cliente_cadastrado: false, tem_endereco_de_costume: false };
  // na prova, o costume de antes da conversa (database/133); sem a migração, nenhum — nunca o de hoje
  const { data, error } = ctx.prova
    ? await supabaseAdmin.rpc("fn_endereco_de_costume", { p_customer_id: cliente.id, p_antes_de: ctx.prova.antesDe })
    : await supabaseAdmin.rpc("rpc_endereco_de_costume", { p_customer_id: cliente.id });
  if (error && ctx.prova) return { ok: true, cliente_cadastrado: true, tem_endereco_de_costume: false };
  if (error || !data?.success) throw new Error(`rpc_endereco_de_costume: ${error?.message ?? data?.message}`);
  return costumeParaFerramenta(data);
}

/** Cidade da Volta e sentido conferidos com os lugares ditos; null = tudo certo. Vale para reservar e para alterar. */
async function conferirLugares(
  lugar: { direcao: "ida" | "volta"; bairro: string | null; endereco: string | null; desembarque: string | null },
  ponto: Linha,
  args: Linha,
  exigeProva: boolean,
  voltaDeCostume: () => Promise<boolean>,
): Promise<Linha | null> {
  // Volta: o lugar citado (rua, referência, casa) só é conhecido na outra cidade? confirma com o cliente (issue #274)
  if (lugar.direcao === "volta" && lugar.endereco && args.cidade_confirmada !== true) {
    const outra = lugarDeOutraCidade(await lugaresNasCidades(lugar.endereco), String(ponto.code));
    if (outra) {
      const junto = outra.junto ? ` (junto da ${outra.junto})` : "";
      return {
        ok: false,
        codigo: "CIDADE_A_CONFIRMAR",
        erro: `${outra.nome}, que conhecemos, fica em ${outra.cidade}${junto}. Pergunte ao cliente se o embarque é mesmo em ${ponto.name}; se ele confirmar, chame de novo com cidade_confirmada=true (senão troque o ponto).`,
      };
    }
  }

  // O LUGAR DIZ O SENTIDO (dono, 15/11 — issue #426): embarque/desembarque que não combinam com Ida/Volta
  if (args.sentido_confirmado !== true) {
    const [{ data: bairrosSl }, { data: locaisBr }] = await Promise.all([
      supabaseAdmin.from("neighborhood_pricing").select("neighborhood"),
      supabaseAdmin.from("boarding_spot_prices").select("local"),
    ]);
    const contra = lugaresContraOSentido(
      {
        direction: lugar.direcao,
        route_point_code: String(ponto.code),
        pickup_detail: lugar.endereco,
        pickup_neighborhood: lugar.bairro,
        dropoff_location: lugar.desembarque,
      },
      {
        bairros: (bairrosSl ?? []) as { neighborhood: string }[],
        locaisDeOutros: ((locaisBr ?? []) as { local: string }[]).map((l) => l.local),
      },
    );
    const sentido = contra ? null : await sentidoPelosLugares({ ...lugar, ponto: String(ponto.code) });
    const certo = sentido?.veredito === "errado" ? sentido.sentidoCerto : null;
    // sem prova pergunta, como o atendente faria (dono, 16/12); o costume da Volta vale como prova
    if (exigeProva && sentido?.veredito === "perguntar" && !(lugar.direcao === "volta" && await voltaDeCostume())) {
      return {
        ok: false,
        codigo: "SENTIDO_A_CONFIRMAR",
        erro: "Os lugares ditos não provam se é Ida ou Volta. Pergunte ao cliente de onde ele sai e para onde vai; não grave nem adivinhe. Com a resposta, chame de novo com o embarque e o desembarque que ele disse; se ele já respondeu o sentido, use sentido_confirmado=true.",
      };
    }
    if (contra || certo) {
      return {
        ok: false,
        codigo: "SENTIDO_NAO_COMBINA",
        erro: `${contra ?? `pelos lugares é ${certo?.toUpperCase()}`}. Embarque em São Luís é Ida; embarque em Pirapemas/Cantanhede é Volta. Confira com o cliente de onde ele sai e para onde vai e chame de novo com o sentido certo (ou com sentido_confirmado=true, se ele confirmar).`,
      };
    }
  }
  return null;
}

/** Volta das reservas anteriores do cliente (na prova, só as de antes da conversa): o costume da cidade. */
async function voltasAnteriores(ctx: ContextoDoAgente): Promise<{ direction: string; route_point_code: string }[]> {
  const cliente = await clienteDaConversa(ctx);
  if (!cliente) return [];
  let q = supabaseAdmin
    .from("reservations")
    .select("status, trip:trips(direction), route_point:route_points(code)")
    .eq("customer_id", cliente.id)
    .is("deleted_at", null)
    .neq("status", "cancelada");
  if (ctx.prova) q = q.lt("created_at", ctx.prova.antesDe);
  const { data } = await q.order("created_at", { ascending: false }).limit(20);
  return ((data ?? []) as Linha[]).map((r) => ({ direction: r.trip?.direction ?? "", route_point_code: r.route_point?.code ?? "" }));
}

async function temVoltaDeCostume(ctx: ContextoDoAgente): Promise<boolean> {
  return !!cidadeDeCostumeDaVolta(await voltasAnteriores(ctx));
}

/** O nome do bairro como na tabela de São Luís (direto, pela memória de apelidos ou parecido); null = desconhecido. */
async function bairroDeSaoLuis(bairro: string): Promise<{ nome: string; parecido: boolean } | null> {
  const [{ data: tabela }, { data: apelidos }] = await Promise.all([
    supabaseAdmin.from("neighborhood_pricing").select("neighborhood"),
    supabaseAdmin.from("bairro_aliases").select("apelido, bairro, confirmado"),
  ]);
  const bairros = (tabela ?? []) as { neighborhood: string }[];
  // só apelido confirmado vale como certo; o não confirmado (palpite da internet/mapa) vira a pergunta "é X?" (issue #825)
  const lista = (apelidos ?? []) as Linha[];
  const certo = bairroDaTabela(bairro, bairros)?.neighborhood ?? bairroPorApelido(bairro, lista.filter((a) => a.confirmado === true));
  if (certo) return { nome: certo, parecido: false };
  const palpite = bairroPorApelido(bairro, lista.filter((a) => a.confirmado !== true));
  if (palpite && bairros.some((b) => b.neighborhood === palpite)) return { nome: palpite, parecido: true };
  const quase = bairroParecido(bairro, bairros)?.bairro.neighborhood;
  return quase ? { nome: quase, parecido: true } : null;
}

/** Lugar que o banco já conhece (parada Retorno, bairro que é ponto E busca) não vira outro ponto calado (issue #631). */
async function lugarDoBanco(direcao: string, ponto: string, endereco: string | null, bairro: string | null, args: Linha) {
  if (direcao !== "ida" || args.conferido_com_cliente === true) return null;
  const r = conferirLugar(
    { textoDoEmbarque: [endereco, bairro].filter(Boolean).join(" "), ponto, buscaEmCasa: ponto === "busca" },
    await equivalencias(),
  );
  if (r.ok) return null;
  // "dito só o bairro, pergunta" (dono, 09/12): com rua para buscar, ele já escolheu a busca em casa
  if (r.motivo === "perguntar_ponto_ou_busca" && ponto === "busca" && endereco) return null;
  return {
    ok: false,
    codigo: "PONTO_A_CONFERIR",
    erro: r.motivo === "perguntar_ponto_ou_busca"
      ? `"${r.lugar}" é parada (${r.pontoSugerido}) e também bairro onde buscamos. Pergunte se ele embarca na parada ou quer busca em casa; com a resposta, chame de novo com o ponto certo e conferido_com_cliente=true.`
      : `"${r.lugar}" é conhecido como o ponto ${r.pontoSugerido}. Pergunte onde ele embarca e chame de novo com o ponto certo (ou com conferido_com_cliente=true se ele confirmar o do pedido).`,
  };
}

/** Ida em "Outros" num bairro da tabela é busca em casa (conferirOutroEmBairro). */
async function outroEmBairro(p: Parameters<typeof conferirOutroEmBairro>[0], args: Linha) {
  if (p.direcao !== "ida" || p.ponto !== "outro") return null;
  const [{ data: bairros }, { data: locais }, { data: apelidos }] = await Promise.all([
    supabaseAdmin.from("neighborhood_pricing").select("neighborhood"),
    supabaseAdmin.from("boarding_spot_prices").select("local"),
    supabaseAdmin.from("bairro_aliases").select("apelido, bairro, confirmado"),
  ]);
  return conferirOutroEmBairro(
    p,
    (bairros ?? []) as { neighborhood: string }[],
    ((locais ?? []) as Linha[]).map((l) => String(l.local)),
    args.conferido_com_cliente === true,
    (apelidos ?? []) as { apelido: string; bairro: string; confirmado: boolean | null }[],
  );
}

/**
 * Sem a marca da equipe, o código confere o que a IA leu contra a conversa antes de gravar (issue #649).
 * `alteracao`: o que muda na reserva; só isso é conferido (issue #809).
 */
async function conferirComAConversa(
  ctx: ContextoDoAgente,
  p: PedidoAConferir,
  args: Linha,
  campos: Parameters<typeof conferirComProva>[1],
  alteracao?: Parameters<typeof conferirPedidoDoAtendente>[2]["alteracao"],
) {
  const costume = p.direcao === "volta" ? cidadeDeCostumeDaVolta(await voltasAnteriores(ctx)) : null;
  const locais = p.ponto === "outro"
    ? (((await supabaseAdmin.from("boarding_spot_prices").select("local")).data ?? []) as Linha[]).map((l) => String(l.local))
    : undefined;
  const atual = conferirPedidoDoAtendente(p, ctx.conversa, {
    bairroConhecido: p.ponto === "busca" && p.bairro ? (await bairroDeSaoLuis(p.bairro)) != null || bairroRepetidoPeloCliente(p.bairro, ctx.conversa) : undefined,
    hoje: ctx.hoje,
    horaAgora: horaCivil(ctx.prova?.agora ?? new Date()),
    costumeDaVolta: costume,
    cidadeConfirmada: args.cidade_confirmada === true,
    sentidoConfirmado: args.sentido_confirmado === true,
    locaisDeOutros: locais,
    telefoneDoCliente: ctx.telefone,
    conferido: args.conferido_com_cliente === true,
    alteracao,
  });
  const r = ctx.semProvaPorCampo ? atual : conferirComProva(atual, campos, args.provas, args.contexto, ctx.conversa);
  return r.ok ? null : { ok: false, codigo: r.codigo, erro: r.erro };
}

/**
 * Nada é gravado, mudado ou cancelado sem o cliente dizer sim ao resumo (dono, 06/12 — issue #674). Só vale para
 * gravação de verdade: a prova e o modo sombra não têm resposta do cliente.
 */
async function esperaOSim(
  ctx: ContextoDoAgente,
  args: Linha,
  item: ItemDoPedido,
  preco: number | null,
  ponto: string | null,
) {
  if (ctx.prova || getBotContext()?.shadow === true) {
    return args.cliente_confirmou === true ? null : { ok: false, codigo: "FALTA_CONFIRMACAO", erro: "O cliente ainda não confirmou. Mostre o resumo ao cliente, espere o \"sim\" e chame de novo com os mesmos dados e cliente_confirmou=true." };
  }
  const salvo = await carregarPedido(ctx.conversationId);
  const mensagens = ctx.conversa.map((m: { id?: number; quem: string; texto: string }) => ({ id: m.id ?? 0, quem: m.quem, texto: m.texto }));
  if (args.cliente_confirmou === true && temSim(salvo, item, ctx.mensagemId, mensagens)) return null;
  (ctx.aResumir ??= []).push({ item, preco, ponto });
  return {
    ok: false,
    codigo: "FALTA_SIM",
    erro: "Ainda não foi gravado. O sistema manda o resumo ao cliente agora: não escreva o resumo. Quando ele disser sim, chame esta ferramenta de novo, com os mesmos dados e cliente_confirmou=true.",
  };
}

/** Na gravação de verdade, a flag do modelo só vale se o código perguntou antes (a prova e a sombra não têm resposta). */
async function comFlagsPerguntadas(args: Linha, ctx: ContextoDoAgente): Promise<Linha> {
  if (ctx.prova || getBotContext()?.shadow === true) return args;
  if (!Object.keys(PERGUNTA_QUE_LIBERA).some((f) => args[f] === true)) return args;
  return soFlagsPerguntadas(args, await carregarPedido(ctx.conversationId), ctx.mensagemId);
}

/** Guarda o código da pergunta que a conferência mandou fazer. */
function anotarPergunta(ctx: ContextoDoAgente, r: unknown) {
  const codigo = String((r as { codigo?: unknown } | null)?.codigo ?? "");
  if (Object.values(PERGUNTA_QUE_LIBERA).some((c) => c.includes(codigo))) (ctx.perguntasDoCodigo ??= []).push(codigo);
  return r;
}

async function criarReserva(args: Linha, ctx: ContextoDoAgente) {
  // o sim é conferido no fim (esperaOSim); aqui os dados são validados mesmo antes dele
  const valido = validarPedidoDeReserva({ ...args, cliente_confirmou: true }, ctx.hoje);
  if (!valido.ok) return { ok: false, codigo: "PEDIDO_INCOMPLETO", problemas: valido.erros };
  const pedido: PedidoValidado = valido.pedido;

  const pontos = (await whatsappService.listRoutePoints(pedido.direcao)) ?? [];
  let ponto = acharPonto(pontos, pedido.ponto);
  // "Outros · Posto Carone": o posto voltou a ser ponto próprio, com o horário dele (issue #486)
  const carone = pontos.find((p) => p.code === PONTO_POSTO_CARONE);
  if (carone && pedido.direcao === "ida" && (!ponto || ponto.code === "outro") && ehPostoCarone(pedido.enderecoEmbarque)) {
    ponto = carone;
    pedido.enderecoEmbarque = null;
  }
  if (!ponto) return { ok: false, codigo: "PONTO_NAO_EXISTE", erro: "Ponto de embarque desconhecido.", pontos_validos: resumoDosPontos(pontos) };

  // "Pátio Norte" é Saramanta, "Janaína" é Vila Janaína: o bairro vai como a tabela chama (issue #649)
  const bairroLido = pedido.bairro;
  if (String(ponto.code) === "busca" && pedido.bairro) {
    const achado = await bairroDeSaoLuis(pedido.bairro);
    if (achado?.parecido && args.conferido_com_cliente !== true) return perguntaDoBairro(pedido.bairro, achado.nome);
    pedido.bairro = achado?.nome ?? pedido.bairro;
  }
  const enderecosErrados = conferirUmaReservaPorEndereco(pedido.quantidade, args.enderecos_dos_passageiros, pedido.enderecoEmbarque, ctx.conversa, ctx.telefone, args.conferido_com_cliente === true);
  if (!enderecosErrados.ok) return enderecosErrados;
  const ehBusca = await outroEmBairro({ direcao: pedido.direcao, ponto: String(ponto.code), endereco: pedido.enderecoEmbarque, bairro: bairroLido }, args);
  if (ehBusca) return ehBusca;
  const naConversa = await conferirComAConversa(
    ctx,
    {
      data: pedido.data,
      direcao: pedido.direcao,
      ponto: String(ponto.code),
      quantidade: pedido.quantidade,
      desembarque: pedido.desembarque || null,
      bairro: bairroLido,
      endereco: pedido.enderecoEmbarque,
    },
    args,
    {
      dia: pedido.data,
      sentido: pedido.direcao,
      // 1 é o padrão; número diferente escrito pelo cliente já é barrado por conferirPedidoDoAtendente
      quantidade: pedido.quantidade > 1 ? pedido.quantidade : null,
      embarque: pedido.enderecoEmbarque || bairroLido || String(ponto.name ?? ponto.code),
      desembarque: pedido.desembarque,
    },
  );
  if (naConversa) return naConversa;

  // desembarque pelo que ele escreveu (e sem cópia do embarque): só completa, nunca trava. Depois da prova por campo
  const lugares = { direcao: pedido.direcao, ponto: String(ponto.code), endereco: pedido.enderecoEmbarque, desembarque: pedido.desembarque };
  completarLugares(lugares, trechoDoPedidoAtual(ctx.conversa), { pontos: { ida: [], volta: [] }, bairros: [], sentidos: [pedido.direcao] });
  pedido.desembarque = lugares.desembarque ?? "";

  const conhecido = await lugarDoBanco(pedido.direcao, String(ponto.code), pedido.enderecoEmbarque, pedido.bairro, args);
  if (conhecido) return conhecido;

  const lugarErrado = await conferirLugares(
    { direcao: pedido.direcao, bairro: pedido.bairro, endereco: pedido.enderecoEmbarque, desembarque: pedido.desembarque },
    ponto,
    args,
    true,
    () => temVoltaDeCostume(ctx),
  );
  if (lugarErrado) return lugarErrado;

  // marcando para outra pessoa (issue #268): a reserva vai para o passageiro, não para quem conversa
  const telPassageiro = telefoneDoPassageiro(args.telefone_passageiro);
  const outro = !!telPassageiro && !variantesTelefone(ctx.telefone).includes(telPassageiro);
  if (outro && !telefoneNaConversa(telPassageiro as string, ctx.conversa)) {
    return { ok: false, codigo: "TELEFONE_FORA_DA_CONVERSA", erro: "Esse telefone não foi escrito pelo cliente nem veio num contato compartilhado. Pergunte o telefone dessa pessoa; nunca invente nem use o do próprio cliente para outra pessoa." };
  }
  const cliente = outro ? await clienteAntesDe(telPassageiro as string, ctx.prova?.antesDe) : await clienteDaConversa(ctx);
  // nome é complementar (dono, 23/11 — issue #504): o que o cliente escreveu, mesmo só o primeiro; sem
  // nenhum, a reserva sai pelo telefone e o nome vem depois. Nunca o do perfil do WhatsApp.
  const nome = cliente?.name || (outro ? String(args.nome_passageiro ?? "").trim() || null : pedido.nomeCliente) || "";
  const complementar = [...(nome ? [] : ["nome"]), ...(pedido.desembarque ? [] : ["destino"])];
  const faltaCompletar = complementar.length
    ? {
        falta_completar: complementar.map((c) =>
          c === "nome"
            ? "o nome do passageiro"
            : pedido.direcao === "volta"
              ? "onde ele desce em São Luís (em casa — o bairro —, Retorno, Rodoviária, BR, Posto Carone ou aeroporto) ou numa cidade do caminho"
              : "a cidade onde ele desce (Pirapemas, Cantanhede ou cidade do caminho)"
        ),
        proximo_passo: "A reserva está feita. Conte isso ao cliente e, na mesma mensagem, peça o que falta em UMA pergunta. Não diga que a reserva depende disso.",
      }
    : {};

  const preco = await valorDoPedido(ponto, {
    bairro: pedido.bairro,
    endereco: pedido.enderecoEmbarque,
    desembarque: pedido.desembarque,
  });
  // sem valor na tabela a reserva sai assim mesmo, com o valor a confirmar (dono, 24/11 — issue #528)
  if (!preco.ok && !semValorNaTabela(preco.erro)) return { ok: false, ...preco.erro };
  const valorUnitario = preco.ok ? preco.preco : 0;
  const valorFalta = !preco.ok || preco.incerto === true;

  // na prova, as vagas como eram antes da conversa (a lotação de hoje conta reservas feitas depois)
  const disp = await disponibilidade(pedido.data, pedido.direcao, ctx.prova);
  // trecho curto: Pirapemas → Cantanhede não ocupa vaga; Matões e Miranda podem ir em pé no ônibus (issue #530)
  const curto = trechoCurto(
    { direction: pedido.direcao, route_point_code: String(ponto.code), pickup_detail: pedido.enderecoEmbarque, dropoff_location: pedido.desembarque },
    disp.capacity == null ? null : Number(disp.capacity),
  );
  const semLugar = disp.available != null && disp.available < pedido.quantidade && !curto.extra;
  if (semLugar && curto.emPe && !cabeEmPe(await foraDasVagas(disp.trip_id), pedido.quantidade)) curto.emPe = false;
  if (semLugar && curto.emPe && args.em_pe !== true) {
    return {
      ok: false,
      codigo: "SO_EM_PE",
      erro: "Não há lugar sentado, mas nesse trecho dá para ir em pé no ônibus. Pergunte se ele aceita e, com o sim, chame de novo com em_pe=true; senão, ofereça outro dia ou a lista de espera.",
    };
  }
  const vaiEmPe = semLugar && curto.emPe;
  if (semLugar && !vaiEmPe) {
    return {
      ok: false,
      codigo: "SEM_VAGAS",
      erro: "Não há vagas suficientes nessa viagem.",
      vagas_disponiveis: Math.max(0, disp.available),
      sugestao: "Ofereça outra data ou a lista de espera (entrar_na_lista_de_espera).",
    };
  }

  // o bot é isento da checagem de duplicidade do banco (é idempotente por mensagem),
  // então a checagem do cliente com ele mesmo é feita aqui
  const existentes = outro ? await reservasDeUmCliente(cliente, ctx.prova, false) : await reservasDoCliente(ctx, true);
  const duplicada = existentes.find(
    (r) => r.trip?.trip_date === pedido.data && r.trip?.direction === pedido.direcao && ["confirmada", "pendente"].includes(r.status),
  );
  if (duplicada) {
    return retornoJaTemReserva(outro, duplicada, "O cliente já tem reserva ativa nessa viagem. Mostre a que existe e pergunte se quer remarcar, aumentar ou manter.");
  }
  // a mesma pessoa noutro cadastro (nono dígito, número ligado, nome completo igual): não duplica calado (issue #632)
  const irma = reservaIrma(
    { telefone: (outro ? telPassageiro : ctx.telefone) as string, nome, data: pedido.data, direcao: pedido.direcao },
    (await retratoDoDia(pedido.data, ctx.prova?.antesDe).catch(() => [])).filter((r) => r.status !== "espera"),
  );
  if (irma.decisao === "ja_existe") {
    return { ok: false, codigo: "JA_TEM_RESERVA", erro: "Já existe reserva deste telefone nessa viagem. Não crie outra: use avisar_equipe e diga ao cliente que a equipe confere." };
  }
  if (irma.decisao === "talvez_irma" && args.conferido_com_cliente !== true) {
    return { ok: false, codigo: "RESERVA_PARECIDA", erro: "Pode já haver reserva para essa pessoa nessa viagem. Sem citar dados de ninguém, pergunte se alguém já reservou para ele; se não, chame de novo com conferido_com_cliente=true." };
  }

  const cidadeFora = await whatsappService.mencionaCidadeIntermediaria([pedido.desembarque, pedido.enderecoEmbarque, pedido.bairro]);
  // cidade intermediária é válida (issue #326): R$ 50+ é normal; abaixo, só pede confirmação em dia cheio.
  // "Outros" reúne locais de São Luís (BR, aeroporto…) e não conta como cidade (#261)
  let fora = false;
  let motivoPendente: string | null = null;
  if (cidadeFora && semAcentoMinusculo(cidadeFora) !== "campestre") {
    const { data: cfg } = await supabaseAdmin.from("settings").select("value").eq("key", "intermediate_review").maybeSingle();
    const regra = regraDoTrecho(cfg?.value);
    const conferido = trechoPrecisaDeConfirmacao({
      preco: valorUnitario,
      vagasDepois: disp.available == null ? null : disp.available - pedido.quantidade,
      ...regra,
    });
    fora = conferido.pendente;
    motivoPendente = conferido.motivo ? `${conferido.motivo} (menciona "${cidadeFora}")` : null;
  }

  // o cliente escreveu outro dia sem reserva (a volta do "ida dia 24 e volta dia 27"): não some calado (issue #649)
  const reservados = [pedido.data, ...existentes.filter((r) => ["confirmada", "pendente"].includes(r.status)).map((r) => String(r.trip?.trip_date ?? ""))];
  const semReserva = diasAindaSemReserva(ctx.conversa, reservados, ctx.hoje);
  const outrosDias = semReserva.length
    ? { dias_ainda_sem_reserva: semReserva, proximo_passo_dos_dias: "O cliente também escreveu esses dias. Se ainda não combinou, pergunte se quer reservar (e em que sentido)." }
    : {};

  // o texto do desembarque que bate com um local cadastrado também vai como "área" (rota do motorista)
  const areas = await whatsappService.listDropoffAreas(pedido.direcao).catch(() => []);
  const dropoffArea = areaDoDesembarque(pedido.desembarque, areas);

  const semSim = await esperaOSim(
    ctx,
    args,
    {
      acao: "criar",
      campos: {
        trip_date: pedido.data,
        direction: pedido.direcao,
        quantity: pedido.quantidade,
        route_point_code: String(ponto.code),
        pickup_neighborhood: pedido.bairro,
        pickup_detail: pedido.enderecoEmbarque,
        dropoff_location: pedido.desembarque || null,
      },
      prova: {},
    },
    valorFalta ? null : calcularTotal(valorUnitario, pedido.quantidade),
    ponto.name ?? null,
  );
  if (semSim) return semSim;

  if (ctx.prova) {
    const id = `prova-${ctx.prova.acoes.length + 1}`;
    anotarNaProva(ctx, {
      tipo: "criar",
      id,
      trip_date: pedido.data,
      direction: pedido.direcao,
      route_point_code: String(ponto.code),
      route_point_name: ponto.name ?? null,
      quantity: pedido.quantidade,
      pickup_neighborhood: pedido.bairro,
      pickup_detail: pedido.enderecoEmbarque,
      dropoff_location: pedido.desembarque || null,
      unit_price: valorFalta ? null : valorUnitario,
      status: fora ? "pendente" : "confirmada",
      turno: ctx.prova.turno,
    });
    ctx.escrita.criou = true;
    (ctx.feitos ??= []).push({ acao: "criar", trip_date: pedido.data, direction: pedido.direcao });
    ctx.reservasCache = undefined;
    const pix = pedido.formaPagamento === "pix" ? await whatsappService.getPix() : null;
    return {
      ok: true,
      situacao: fora ? "pendente (fora da área padrão; a equipe confirma e avisa)" : "confirmada",
      data: pedido.data,
      direcao: pedido.direcao,
      ponto: ponto.name,
      quantidade: pedido.quantidade,
      ...(valorFalta
        ? { valor: "a confirmar por um atendente: não diga valor" }
        : { preco_por_passagem: valorUnitario, total: calcularTotal(valorUnitario, pedido.quantidade) }),
      forma_pagamento: pedido.formaPagamento,
      chave_pix: pix ? { chave: pix.key, titular: pix.name ?? null } : null,
      lembrete: pix ? "Se pagar por Pix, o cliente envia o comprovante aqui mesmo." : null,
      ...faltaCompletar,
      ...outrosDias,
    };
  }

  try {
    const r = await whatsappService.createReservation(ctx.conversationId, {
      tripDate: pedido.data,
      direction: pedido.direcao,
      customerName: nome,
      customerPhone: outro ? telPassageiro : ctx.telefone,
      routePointCode: ponto.code,
      quantity: pedido.quantidade,
      unitPrice: valorUnitario,
      paymentMethod: pedido.formaPagamento,
      pickupNeighborhood: pedido.bairro,
      pickupDetail: pedido.enderecoEmbarque,
      dropoffLocation: pedido.desembarque || null,
      dropoffArea,
      status: fora ? "pendente" : "confirmada",
      pendingReason: motivoPendente,
      extraData: { origem: "agente", ...marcaDeTeste(), ...(complementar.length ? { complementar } : {}), ...(valorFalta ? { a_confirmar: ["valor"] } : {}), ...(vaiEmPe ? { fora_lotacao: true, em_pe: true } : {}) },
      waMessageId: chaveDaReservaDoAgente(ctx.mensagemId, "agente", pedido.data, pedido.direcao, outro ? telPassageiro : null),
    });
    ctx.escrita.criou = true;
    (ctx.feitos ??= []).push({ acao: "criar", reservation_id: r.reservation_id, trip_date: pedido.data, direction: pedido.direcao });
    ctx.reservasCache = undefined;
    // nome completo dado pelo cliente completa o cadastro que tinha só um nome/apelido
    if (!outro && cliente && nomeDeveSerCompletado(cliente.name, pedido.nomeCliente)) {
      await whatsappService
        .completarNomeDoCliente(ctx.conversationId, r.reservation_id, cliente.id, pedido.nomeCliente as string)
        .catch((e) => console.error("Falha ao completar o nome do cliente:", String(e).slice(0, 200)));
    }
    if (r.status === "pendente") {
      await whatsappService.enqueueAreaReviewAlert(r.reservation_id, {
        motivo: motivoPendente,
        cidade: cidadeFora,
        dropoff: pedido.desembarque,
        pickup_detail: pedido.enderecoEmbarque,
        telefone: ctx.telefone,
      });
    }
    const pix = pedido.formaPagamento === "pix" ? await whatsappService.getPix() : null;
    return {
      ok: true,
      situacao: r.status === "pendente" ? "pendente (fora da área padrão; a equipe confirma e avisa)" : "confirmada",
      data: pedido.data,
      direcao: pedido.direcao,
      ponto: ponto.name,
      quantidade: pedido.quantidade,
      ...(valorFalta
        ? { valor: "a confirmar por um atendente: não diga valor" }
        : { preco_por_passagem: valorUnitario, total: calcularTotal(valorUnitario, pedido.quantidade) }),
      forma_pagamento: pedido.formaPagamento,
      chave_pix: pix ? { chave: pix.key, titular: pix.name ?? null } : null,
      lembrete: pix ? "Se pagar por Pix, o cliente envia o comprovante aqui mesmo." : null,
      simulado: getBotContext()?.shadow === true,
      ...faltaCompletar,
      ...outrosDias,
    };
  } catch (err) {
    if (err instanceof WhatsappServiceError && err.code === "BOT_BLOQUEADO") {
      // o banco recusou: a equipe está na conversa. Nada foi gravado e nada de dizer que deu certo.
      return { ok: false, codigo: "BOT_BLOQUEADO", erro: "Nada foi gravado: a equipe está atendendo esta conversa. NÃO diga que a reserva foi feita ou alterada; diga que a equipe confirma em instantes." };
    }
    if (err instanceof WhatsappServiceError && err.code === "RESERVA_DUPLICADA") {
      // o banco barrou a corrida (duas criações da mesma pessoa/viagem); de terceiro, sem dados
      if (outro) return retornoJaTemReserva(true, { id: "", quantity: 0, status: "" }, "");
      return { ok: false, codigo: "JA_TEM_RESERVA", erro: "O cliente já tem reserva ativa nessa viagem. Consulte as reservas dele, mostre a que existe e pergunte se quer remarcar, aumentar ou manter." };
    }
    if (err instanceof WhatsappServiceError && err.code === "RESERVATION_REJECTED") {
      return { ok: false, codigo: "RECUSADA_PELO_SISTEMA", erro: err.message };
    }
    throw err;
  }
}

async function acharReservaDoCliente(ctx: ContextoDoAgente, id: unknown): Promise<Linha | null> {
  const reservas = await reservasDoCliente(ctx, true);
  return reservas.find((r) => r.id === String(id ?? "")) ?? null;
}

/** O dia/sentido que o cliente citou tem de casar com a reserva escolhida (reservasCitadas, do revisor). */
async function conferirReservaEscolhida(ctx: ContextoDoAgente, reserva: Linha) {
  const ativas = (await reservasDoCliente(ctx)).filter((r) => ["confirmada", "pendente"].includes(r.status) && r.trip?.trip_date);
  const r = conferirReservaCitada(
    reserva.id,
    ativas.map((x) => ({ id: x.id, data: String(x.trip.trip_date), direcao: (x.trip.direction === "volta" ? "volta" : "ida") as "ida" | "volta" })),
    ctx.conversa,
  );
  return r.ok ? null : { ok: false, codigo: r.codigo, erro: r.erro };
}

/** As reservas de hoje em diante do cliente, no formato das conferências de "qual reserva". */
async function reservasParaEscolher(ctx: ContextoDoAgente) {
  return (await reservasDoCliente(ctx))
    .filter((r) => String(r.trip?.trip_date ?? "") >= ctx.hoje)
    .map((r) => ({
      id: String(r.id),
      data: String(r.trip.trip_date),
      direcao: (r.trip.direction === "volta" ? "volta" : "ida") as "ida" | "volta",
      quantidade: Number(r.quantity ?? 1),
      tipo: r.type ?? "passagem",
      criada_em: r.created_at ?? null,
    }));
}

/** Viagem que já passou não é alterada nem cancelada pelo atendente. */
function viagemJaPassou(reserva: Linha, ctx: ContextoDoAgente): Linha | null {
  const dia = String(reserva.trip?.trip_date ?? "");
  return dia && dia < ctx.hoje
    ? { ok: false, codigo: "VIAGEM_JA_PASSOU", erro: "Essa viagem já passou. Se o cliente quer outra, é uma reserva nova." }
    : null;
}

async function alterarReserva(args: Linha, ctx: ContextoDoAgente) {
  const reserva = await acharReservaDoCliente(ctx, args.reserva_id);
  if (!reserva) return { ok: false, codigo: "RESERVA_NAO_E_DESTE_CLIENTE", erro: "Reserva não encontrada entre as reservas ativas deste cliente." };
  const passou = viagemJaPassou(reserva, ctx);
  if (passou) return passou;
  if (reserva.type && reserva.type !== "passagem") {
    return { ok: false, codigo: "NAO_E_PASSAGEM", erro: "Encomenda ou frete só a equipe muda: use chamar_atendente com o que o cliente quer." };
  }

  const direcaoAtual = (reserva.trip?.direction === "volta" ? "volta" : "ida") as "ida" | "volta";
  const direcaoNova = (["ida", "volta"].includes(String(args.nova_direcao)) ? args.nova_direcao : direcaoAtual) as "ida" | "volta";
  const pontosAntigos = (await whatsappService.listRoutePoints(direcaoAtual)) ?? [];
  const pontos = direcaoNova === direcaoAtual ? pontosAntigos : ((await whatsappService.listRoutePoints(direcaoNova)) ?? []);
  // "Outros · Posto Carone" é ponto próprio, com o horário dele (issue #486)
  const pedido = { ...args };
  const pedidoPonto = pedido.novo_ponto ? acharPonto(pontos, String(pedido.novo_ponto)) : null;
  if (
    direcaoNova === "ida" && pedidoPonto?.code === "outro" && ehPostoCarone(String(pedido.novo_endereco ?? "")) &&
    pontos.some((p) => p.code === PONTO_POSTO_CARONE)
  ) {
    pedido.novo_ponto = PONTO_POSTO_CARONE;
    pedido.novo_endereco = "";
  }
  const atual: ReservaAtual = {
    data: String(reserva.trip?.trip_date ?? ""),
    direcao: direcaoAtual,
    ponto: String(reserva.route_point?.code ?? ""),
    bairro: reserva.pickup_neighborhood ?? null,
    endereco: reserva.pickup_detail ?? null,
    desembarque: reserva.dropoff_location ?? null,
    quantidade: Number(reserva.quantity ?? 1),
    pagamento: reserva.payment_method ?? null,
  };
  const montada = montarAlteracao(atual, pedido, ctx.hoje, (nome) => {
    const p = acharPonto(pontos, nome);
    return p ? String(p.code) : null;
  });
  if (!montada.ok) {
    return montada.codigo === "PONTO_NAO_EXISTE"
      ? { ok: false, codigo: montada.codigo, erro: montada.erro, pontos_validos: resumoDosPontos(pontos) }
      : { ok: false, codigo: montada.codigo, erro: montada.erro };
  }
  const a = montada.alteracao;
  // a citação do dia/sentido é do que muda: com dia ou sentido novo, "sexta" pode ser o destino, não a reserva
  if (!a.mudou.viagem) {
    const outra = await conferirReservaEscolhida(ctx, reserva);
    if (outra) return outra;
  }
  const ponto = acharPonto(pontos, a.ponto);
  if (!ponto) return { ok: false, codigo: "PONTO_NAO_EXISTE", erro: "Ponto de embarque desconhecido.", pontos_validos: resumoDosPontos(pontos) };
  // prova só do que muda
  const mudados = {
    dia: a.data !== atual.data ? a.data : null,
    sentido: a.direcao !== atual.direcao ? a.direcao : null,
    quantidade: a.quantidade !== atual.quantidade ? a.quantidade : null,
    embarque: a.mudou.ponto || a.mudou.embarque ? a.endereco || a.bairro || String(ponto.name ?? ponto.code) : null,
    desembarque: a.mudou.desembarque ? a.desembarque : null,
  };
  const qual = conferirQualReserva(reserva.id, await reservasParaEscolher(ctx), ctx.conversa);
  if (!qual.ok) return qual;
  const mudouEmbarque = a.mudou.ponto || a.mudou.embarque;
  const naConversa = await conferirComAConversa(
    ctx,
    {
      data: a.data,
      direcao: a.direcao,
      ponto: a.ponto,
      quantidade: a.quantidade,
      desembarque: a.desembarque,
      endereco: mudouEmbarque ? a.endereco : null,
    },
    args,
    mudados,
    {
      dia: a.data !== atual.data,
      sentido: a.direcao !== atual.direcao,
      ponto: a.mudou.ponto,
      embarque: mudouEmbarque,
      quantidade: a.mudou.quantidade,
      quantidadeAntes: atual.quantidade,
    },
  );
  if (naConversa) return naConversa;
  // dia e quantidade novos passam pela mesma conferência de quem reserva (frente 6)
  const mudanca = conferirMudancaDoAtendente(
    { data: mudados.dia, quantidade: mudados.quantidade != null ? { nova: a.quantidade, atual: atual.quantidade } : null },
    ctx.conversa,
    { hoje: ctx.hoje, conferido: args.conferido_com_cliente === true },
  );
  if (!mudanca.ok) return { ok: false, codigo: mudanca.codigo, erro: mudanca.erro };
  if (a.mudou.ponto || a.mudou.embarque) {
    const ehBusca = await outroEmBairro(a, args);
    if (ehBusca) return ehBusca;
  }
  // bairro novo passa pela mesma conferência de quem reserva (nome da tabela, conhecido e escrito)
  if (a.ponto === "busca" && a.bairro && a.bairro !== atual.bairro) {
    const achado = await bairroDeSaoLuis(a.bairro);
    if (achado?.parecido && args.conferido_com_cliente !== true) return perguntaDoBairro(a.bairro, achado.nome);
    const conhecido = achado?.nome;
    const errado = args.conferido_com_cliente === true ? null : conferirBairro(
      { ponto: a.ponto, bairro: a.bairro },
      ctx.conversa,
      { bairroConhecido: conhecido != null || bairroRepetidoPeloCliente(a.bairro, ctx.conversa) },
    );
    if (errado) return errado;
    a.bairro = conhecido ?? a.bairro;
  }
  if (a.quantidade > atual.quantidade) {
    const enderecosErrados = conferirUmaReservaPorEndereco(a.quantidade, args.enderecos_dos_passageiros, a.endereco, ctx.conversa, ctx.telefone, args.conferido_com_cliente === true);
    if (!enderecosErrados.ok) return enderecosErrados;
  }

  if (mudouEmbarque) {
    const lugar = await lugarDoBanco(a.direcao, a.ponto, a.endereco, a.bairro, args);
    if (lugar) return lugar;
  }
  if (a.mudou.ponto || a.mudou.embarque || a.mudou.desembarque) {
    const lugarErrado = await conferirLugares(a, ponto, args, a.mudou.viagem && a.direcao !== atual.direcao, () => temVoltaDeCostume(ctx));
    if (lugarErrado) return lugarErrado;
  }

  const emEspera = reserva.status === "espera";
  if (a.mudou.viagem) {
    const outra = (await reservasDoCliente(ctx)).find(
      (r) => r.id !== reserva.id && r.trip?.trip_date === a.data && r.trip?.direction === a.direcao && ["confirmada", "pendente"].includes(r.status),
    );
    if (outra) {
      return {
        ok: false,
        codigo: "JA_TEM_RESERVA",
        erro: "O cliente já tem outra reserva ativa nessa viagem. Mostre as duas e pergunte o que ele prefere.",
        reserva_existente: { reserva_id: outra.id, quantidade: outra.quantity, status: outra.status, ponto: outra.route_point?.name ?? null },
      };
    }
  }
  const precisa = lugaresAMais(atual, a);
  if (precisa > 0 && !emEspera && reserva.extra_data?.fora_lotacao !== true) {
    const disp = await disponibilidade(a.data, a.direcao, ctx.prova);
    const curto = trechoCurto(
      { direction: a.direcao, route_point_code: a.ponto, pickup_detail: a.endereco, dropoff_location: a.desembarque },
      disp.capacity == null ? null : Number(disp.capacity),
    );
    if (!curto.extra && disp.available != null && disp.available < precisa) {
      return {
        ok: false,
        codigo: "SEM_VAGAS",
        erro: "Não há vagas para essa mudança. A reserva continua como estava: diga isso ao cliente.",
        vagas_disponiveis: Math.max(0, disp.available),
        sugestao: "Ofereça outro dia ou a lista de espera.",
      };
    }
  }

  // valor: só muda quando muda o lugar, e só se o valor de agora veio da tabela (o que a equipe combinou fica)
  const valor: { novo?: number; aConfirmar?: boolean } = {};
  if (mudaOValor(a)) {
    const preco = await valorDoPedido(ponto, { bairro: a.bairro, endereco: a.endereco, desembarque: a.desembarque ?? "" });
    if (!preco.ok && !semValorNaTabela(preco.erro)) return { ok: false, ...preco.erro };
    const pontoAntigo = acharPonto(pontosAntigos, atual.ponto);
    const antes = pontoAntigo
      ? await valorDoPedido(pontoAntigo, { bairro: atual.bairro, endereco: atual.endereco, desembarque: atual.desembarque ?? "" })
      : null;
    const gravado = Number(reserva.unit_price ?? 0);
    const daTabela = gravado <= 0 || (antes?.ok === true && antes.preco === gravado);
    if (daTabela) {
      valor.aConfirmar = !preco.ok || preco.incerto === true;
      if (preco.ok && preco.incerto !== true) valor.novo = preco.preco;
      else if (!preco.ok) valor.novo = 0;
    }
  }

  const mudancas = Object.entries(a.mudou).filter(([, v]) => v).map(([k]) => k);
  const comoFicou = {
    data: a.data,
    direcao: a.direcao,
    ponto: ponto.name,
    ...(a.bairro ? { bairro: a.bairro } : {}),
    ...(a.endereco ? { endereco: a.endereco } : {}),
    desembarque: a.desembarque ?? "(não informado)",
    quantidade: a.quantidade,
    ...(valor.aConfirmar ? { valor: "a confirmar por um atendente: não diga valor" } : {}),
    ...(valor.novo ? { preco_por_passagem: valor.novo, total: calcularTotal(valor.novo, a.quantidade) } : {}),
  };

  const semSim = await esperaOSim(
    ctx,
    args,
    {
      acao: "alterar",
      reservation_id: reserva.id,
      campos: {
        trip_date: a.data,
        direction: a.direcao,
        quantity: a.quantidade,
        route_point_code: a.ponto,
        pickup_neighborhood: a.bairro,
        pickup_detail: a.endereco,
        dropoff_location: a.desembarque,
      },
      prova: {},
    },
    valor.novo ? calcularTotal(valor.novo, a.quantidade) : null,
    ponto.name ?? null,
  );
  if (semSim) return semSim;

  if (ctx.prova) {
    const daProva = ctx.prova.acoes.find((x) => x.tipo === "criar" && x.id === reserva.id);
    if (daProva && daProva.tipo === "criar") {
      daProva.trip_date = a.data;
      daProva.direction = a.direcao;
      daProva.route_point_code = a.ponto;
      daProva.route_point_name = ponto.name ?? null;
      daProva.pickup_neighborhood = a.bairro;
      daProva.pickup_detail = a.endereco;
      daProva.dropoff_location = a.desembarque;
      daProva.quantity = a.quantidade;
      if (valor.novo != null) daProva.unit_price = valor.novo || null;
    }
    anotarNaProva(ctx, { tipo: "remarcar", reserva_id: reserva.id, da_prova: !!daProva, detalhe: { mudancas, ...comoFicou }, turno: ctx.prova.turno });
    ctx.escrita.alterou = true;
    (ctx.feitos ??= []).push({ acao: "alterar", reservation_id: reserva.id, trip_date: a.data, direction: a.direcao });
    ctx.reservasCache = undefined;
    return { ok: true, alterada: true, mudou: mudancas, como_ficou: comoFicou };
  }

  const areas = await whatsappService.listDropoffAreas(a.direcao).catch(() => []);
  const detalhes = detalhesDaAlteracao(a, areaDoDesembarque(a.desembarque ?? "", areas) ?? null);
  if (valor.novo != null) detalhes.unit_price = valor.novo;
  const pendentes = ((reserva.extra_data?.a_confirmar ?? []) as string[]).filter((x) => x !== "valor");
  try {
    await whatsappService.alterarReserva(ctx.conversationId, reserva.id, {
      detalhes,
      mover: a.mudou.viagem || a.mudou.ponto ? { trip_date: a.data, direction: a.direcao, route_point_code: a.ponto } : null,
      quantidade: a.mudou.quantidade ? a.quantidade : null,
      extra: valor.aConfirmar == null ? null : { a_confirmar: valor.aConfirmar ? [...pendentes, "valor"] : pendentes },
      resumo: mudancas,
    }, { mensagemId: ctx.mensagemId });
    ctx.escrita.alterou = true;
    (ctx.feitos ??= []).push({ acao: "alterar", reservation_id: reserva.id, trip_date: a.data, direction: a.direcao });
    ctx.reservasCache = undefined;
    if (a.mudou.nome && a.nome) {
      const cliente = await clienteDaConversa(ctx);
      if (cliente) {
        await whatsappService
          .completarNomeDoCliente(ctx.conversationId, reserva.id, cliente.id, a.nome)
          .catch((e) => console.error("Falha ao mudar o nome do cliente:", String(e).slice(0, 200)));
      }
    }
    const pagos = a.mudou.quantidade || valor.novo != null
      ? ((await whatsappService.checkPaymentStatus(reserva.id).catch(() => [])) ?? []).some((p: Linha) => p.status === "pago")
      : false;
    return {
      ok: true,
      alterada: true,
      mudou: mudancas,
      como_ficou: comoFicou,
      ...(pagos ? { aviso: "Essa reserva já estava paga e a quantidade ou o lugar mudou: use avisar_equipe para conferir a diferença." } : {}),
      simulado: getBotContext()?.shadow === true,
    };
  } catch (err) {
    if (err instanceof WhatsappServiceError && err.code === "BOT_BLOQUEADO") {
      // o banco recusou: a equipe está na conversa. Nada foi gravado e nada de dizer que deu certo.
      return { ok: false, codigo: "BOT_BLOQUEADO", erro: "Nada foi gravado: a equipe está atendendo esta conversa. NÃO diga que a reserva foi feita ou alterada; diga que a equipe confirma em instantes." };
    }
    if (err instanceof WhatsappServiceError && err.code === "MOVE_REJECTED") {
      return { ok: false, codigo: "RECUSADA_PELO_SISTEMA", erro: `${err.message} A reserva continua como estava: diga isso ao cliente.` };
    }
    throw err;
  }
}

async function cancelarReserva(args: Linha, ctx: ContextoDoAgente) {
  const reserva = await acharReservaDoCliente(ctx, args.reserva_id);
  if (!reserva) return { ok: false, codigo: "RESERVA_NAO_E_DESTE_CLIENTE", erro: "Reserva não encontrada entre as reservas ativas deste cliente." };
  const passou = viagemJaPassou(reserva, ctx);
  if (passou) return passou;
  const evidencia = String(args.evidencia ?? "").trim();
  const paga = ((await whatsappService.checkPaymentStatus(reserva.id).catch(() => [])) ?? []).some((p: Linha) => p.status === "pago");
  const conferido = conferirCancelamento(reserva.id, await reservasParaEscolher(ctx), ctx.conversa, evidencia, paga);
  if (!conferido.ok) return { ok: false, codigo: conferido.codigo, erro: conferido.erro };
  const feito: Feito = { acao: "cancelar", reservation_id: reserva.id, trip_date: reserva.trip?.trip_date, direction: reserva.trip?.direction };
  const semSim = await esperaOSim(
    ctx,
    args,
    { acao: "cancelar", reservation_id: reserva.id, campos: { trip_date: reserva.trip?.trip_date, direction: reserva.trip?.direction }, prova: {} },
    null,
    null,
  );
  if (semSim) return semSim;
  if (ctx.prova) {
    const daProva = ctx.prova.acoes.find((a) => a.tipo === "criar" && a.id === reserva.id);
    if (daProva && daProva.tipo === "criar") daProva.cancelada = true;
    anotarNaProva(ctx, { tipo: "cancelar", reserva_id: reserva.id, da_prova: !!daProva, turno: ctx.prova.turno });
    ctx.escrita.cancelou = true;
    (ctx.feitos ??= []).push(feito);
    ctx.reservasCache = undefined;
    return { ok: true, cancelada: true };
  }
  try {
    await whatsappService.cancelReservation(ctx.conversationId, reserva.id, { doAgente: true, mensagemId: ctx.mensagemId });
  } catch (err) {
    if (err instanceof WhatsappServiceError && err.code === "BOT_BLOQUEADO") {
      // o banco recusou: a equipe está na conversa. Nada foi cancelado e nada de dizer que deu certo.
      return { ok: false, codigo: "BOT_BLOQUEADO", erro: "Nada foi gravado: a equipe está atendendo esta conversa. NÃO diga que a reserva foi cancelada; diga que a equipe confirma em instantes." };
    }
    throw err;
  }
  ctx.escrita.cancelou = true;
  (ctx.feitos ??= []).push(feito);
  ctx.reservasCache = undefined;
  return { ok: true, cancelada: true, simulado: getBotContext()?.shadow === true };
}

async function entrarNaListaDeEspera(args: Linha, ctx: ContextoDoAgente) {
  const data = String(args.data ?? "");
  const direcao = String(args.direcao ?? "");
  const quantidade = Number(args.quantidade);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || data < ctx.hoje) return { ok: false, erro: "data inválida ou já passou" };
  if (direcao !== "ida" && direcao !== "volta") return { ok: false, erro: "direcao deve ser ida ou volta" };
  if (!Number.isInteger(quantidade) || quantidade < 1) return { ok: false, erro: "quantidade inválida" };
  const cliente = await clienteDaConversa(ctx);
  // nome é complementar (issue #504): a espera vale pelo telefone
  const nome = cliente?.name || String(args.nome_cliente ?? "").trim() || "";
  if (ctx.prova) {
    anotarNaProva(ctx, { tipo: "espera", trip_date: data, direction: direcao, quantity: quantidade, turno: ctx.prova.turno });
    ctx.escrita.esperou = true;
    (ctx.feitos ??= []).push({ acao: "criar", trip_date: data, direction: direcao });
    return { ok: true, na_lista_de_espera: true };
  }
  try {
    await whatsappService.createReservation(ctx.conversationId, {
      tripDate: data,
      direction: direcao,
      customerName: nome,
      customerPhone: ctx.telefone,
      routePointCode: null,
      quantity: quantidade,
      unitPrice: 0,
      status: "espera",
      // mesma trava do criar; quem já tem reserva na viagem ainda pode esperar por mais lugares
      extraData: { origem: "agente", ...marcaDeTeste(), permitir_duplicada: "true" },
      waMessageId: chaveDaReservaDoAgente(ctx.mensagemId, "espera", data, direcao),
    });
  } catch (err) {
    if (err instanceof WhatsappServiceError && err.code === "BOT_BLOQUEADO") {
      return { ok: false, codigo: "BOT_BLOQUEADO", erro: "Nada foi gravado: a equipe está atendendo esta conversa. NÃO diga que entrou na lista de espera; diga que a equipe confirma em instantes." };
    }
    throw err;
  }
  ctx.escrita.esperou = true;
  (ctx.feitos ??= []).push({ acao: "criar", trip_date: data, direction: direcao });
  ctx.reservasCache = undefined;
  return { ok: true, na_lista_de_espera: true, simulado: getBotContext()?.shadow === true };
}

/** Executa uma ferramenta; erro inesperado vira resultado (o modelo explica ao cliente ou chama a equipe). */
export async function executarFerramenta(nome: string, args: Linha, ctx: ContextoDoAgente): Promise<unknown> {
  try {
    switch (nome) {
      case "consultar_viagem":
        return await consultarViagem(args, ctx);
      case "andamento_da_viagem":
        return await andamentoDaViagem(args, ctx);
      case "listar_pontos_e_precos":
        return await listarPontosEPrecos(args);
      case "calcular_valor":
        return await calcularValor(args);
      case "ver_minhas_reservas":
        return await verMinhasReservas(ctx);
      case "endereco_de_costume":
        return await enderecoDeCostume(ctx);
      case "onde_fica":
        return await ondeFica(args);
      case "criar_reserva":
        return anotarPergunta(ctx, await criarReserva(await comFlagsPerguntadas(args, ctx), ctx));
      case "alterar_reserva":
        return anotarPergunta(ctx, await alterarReserva(await comFlagsPerguntadas(args, ctx), ctx));
      case "cancelar_reserva":
        return await cancelarReserva(args, ctx);
      case "entrar_na_lista_de_espera":
        return await entrarNaListaDeEspera(args, ctx);
      case "avisar_equipe":
        if (ctx.prova) {
          anotarNaProva(ctx, { tipo: "avisar_equipe", texto: `${String(args.assunto ?? "").trim()}: ${String(args.detalhe ?? "").trim()}`.slice(0, 500), turno: ctx.prova.turno });
          return { ok: true, equipe_avisada: true };
        }
        await whatsappService.avisarEquipe(ctx.conversationId, `${String(args.assunto ?? "").trim()}: ${String(args.detalhe ?? "").trim()}`);
        return { ok: true, equipe_avisada: true };
      case "chamar_atendente":
        if (ctx.prova) {
          anotarNaProva(ctx, { tipo: "chamar_atendente", texto: `${String(args.motivo ?? "").trim()} — ${String(args.resumo_para_equipe ?? "").trim()}`.slice(0, 500), turno: ctx.prova.turno });
          ctx.transferiu = true;
          return { ok: true, transferido: true, proximo_passo: "Avise o cliente, em uma frase, que a equipe vai assumir." };
        }
        await whatsappService.transferToHuman(
          ctx.conversationId,
          `${String(args.motivo ?? "").trim()} — ${String(args.resumo_para_equipe ?? "").trim()}`.slice(0, 900),
        );
        ctx.transferiu = true;
        ctx.perguntaSemResposta = perguntaSemResposta(args.pergunta_sem_resposta);
        return { ok: true, transferido: true, proximo_passo: "Avise o cliente, em uma frase, que a equipe vai assumir." };
      case "anotar_pedido": {
        const itens = itensAnotados(args.itens);
        // guardado só no fim do turno (salvarFimDoTurno); nada é gravado aqui
        ctx.anotado = { itens, desistiu: args.desistiu === true };
        return { ok: true, falta_em_cada_item: itens.map(oQueFalta) };
      }
      case "nao_responder":
        ctx.silencio = true;
        return { ok: true };
      default:
        return { ok: false, erro: `ferramenta desconhecida: ${nome}` };
    }
  } catch (err) {
    if (err instanceof WhatsappServiceError && err.code === "HUMAN_MODE_ACTIVE") {
      ctx.parar = true;
      return { ok: false, codigo: "ATENDIMENTO_HUMANO", erro: "A conversa já está com a equipe." };
    }
    console.error(JSON.stringify({ evento: "bot_agente_ferramenta_erro", ferramenta: nome, erro: String(err).slice(0, 300) }));
    return { ok: false, codigo: "ERRO_NO_SISTEMA", erro: "Falha ao consultar/gravar no sistema. Não invente: chame o atendente se for preciso." };
  }
}

/**
 * Em que cidade(s) aparece cada lugar citado (rua, ponto de referência, casa de alguém,
 * povoado) e com o que ele anda junto. Base que aprende com as reservas (issue #274). Melhor esforço.
 */
export async function lugaresNasCidades(texto: string | null | undefined): Promise<LugarNasCidades[]> {
  if (!texto || String(texto).trim().length < 3) return [];
  const { data, error } = await supabaseAdmin.rpc("fn_lugares_no_texto", { p_texto: String(texto).slice(0, 300) });
  if (error) {
    console.log(JSON.stringify({ evento: "bot_aviso", aviso: "lugares_nao_consultados", erro: error.message.slice(0, 200) }));
    return [];
  }
  return (data ?? []) as LugarNasCidades[];
}

/** Ruas, bairros e referências do OpenStreetMap (© OpenStreetMap contributors, ODbL). Só para perguntar: nunca decide. */
async function lugaresNoMapa(texto: string): Promise<Linha[]> {
  if (texto.trim().length < 3) return [];
  const { data } = await supabaseAdmin.rpc("fn_osm_no_texto", { p_texto: texto.slice(0, 300) });
  return (data ?? []) as Linha[];
}

/** Ferramenta onde_fica: o que a base sabe sobre um lugar de Pirapemas/Cantanhede. */
async function ondeFica(args: Linha) {
  const lugares = await lugaresNasCidades(String(args.lugar ?? ""));
  if (!lugares.length) {
    const noMapa = await lugaresNoMapa(String(args.lugar ?? ""));
    if (noMapa.length) {
      return {
        ok: true,
        conhecido: false,
        no_mapa: noMapa,
        dica: "Só o mapa conhece esse nome, e pode estar errado: confirme com o cliente a cidade e o bairro. Nome em mais de uma cidade não diz a cidade.",
      };
    }
    return { ok: true, conhecido: false, dica: "Não conhecemos esse lugar: pergunte a cidade (Pirapemas ou Cantanhede) e a rua." };
  }
  return {
    ok: true,
    conhecido: true,
    lugares: lugares.map((l) => ({
      nome: l.nome,
      tipo: l.tipo,
      cidades: [l.em_pirapemas ? "Pirapemas" : null, l.em_cantanhede ? "Cantanhede" : null].filter(Boolean),
      reservas: { pirapemas: l.reservas_pirapemas, cantanhede: l.reservas_cantanhede },
      junto: { pirapemas: l.junto_pirapemas ?? null, cantanhede: l.junto_cantanhede ?? null },
    })),
    lembrete: "Use para CONFIRMAR com o cliente (ex.: 'É a choperia do Riba, na Lister Caldas, em Pirapemas?'); a cidade só vale quando ele confirmar.",
  };
}
