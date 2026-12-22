import {
  AlertTriangle,
  ArrowRight,
  Bus,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Inbox,
  Landmark,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Route,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  Wifi,
  X,
} from "lucide-react";
import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense } from "react";
import { useAuth } from "../auth/AuthProvider.jsx";
import { useDropoffAreas } from "../hooks/useDropoffAreas.js";
import { useEnsureTrips } from "../hooks/useEnsureTrips.js";
import { useExpenseCategories } from "../hooks/useExpenseCategories.js";
import { useGlobalSearch } from "../hooks/useGlobalSearch.js";
import { useNeighborhoodPricing } from "../hooks/useNeighborhoodPricing.js";
import { useNotifications } from "../hooks/useNotifications.js";
import { usePendencias } from "../hooks/usePendencias.js";
import { useReservationsWindow } from "../hooks/useReservations.js";
import { useRouteConfig } from "../hooks/useRouteConfig.js";
import { useSettings } from "../hooks/useSettings.js";
import { useViagensDoPeriodo } from "../hooks/useViagensDoPeriodo.js";

import { useVehicles } from "../hooks/useVehicles.js";

import { pedidoDaPendencia } from "../domain/assistente.js";
import { AvisoListaCortada } from "../ui/AvisoListaCortada.jsx";
import { AvisoSemInternet } from "../ui/AvisoSemInternet.jsx";
import { FolhaDeBaixo } from "../ui/FolhaDeBaixo.jsx";
import { PuxarParaAtualizar } from "../ui/PuxarParaAtualizar.jsx";
import { VideoBackdrop } from "../ui/VideoBackdrop.jsx";
import { TabSkeleton } from "../ui/skeletons/TabSkeleton.jsx";
import { AvisoAgendadoSemReserva } from "./AvisoAgendadoSemReserva.jsx";
import { SubAbas, grupoDaTela } from "./SubAbas.jsx";
import { ConfirmarVeiculoDoDia } from "./VeiculoDoDia.jsx";
import { Assistente } from "./assistente/Assistente.jsx";
import { AssistenteProvider, useAbrirAssistente } from "./assistente/contexto.jsx";
import { PedidoProvider } from "./pedido/contexto.jsx";

const PendenciasTab = React.lazy(() => import("./tabs/PendenciasTab.jsx"));
const PassageirosTab = React.lazy(() => import("./tabs/PassageirosTab.jsx"));
const ListaTab = React.lazy(() => import("./tabs/ListaTab.jsx"));
const OperacaoTab = React.lazy(() => import("./tabs/OperacaoTab.jsx"));
const DashboardTab = React.lazy(() => import("./tabs/DashboardTab.jsx"));
const FinanceiroTab = React.lazy(() => import("./tabs/FinanceiroTab.jsx"));
const GestaoTab = React.lazy(() => import("./tabs/GestaoTab.jsx"));
const SistemaTab = React.lazy(() => import("./tabs/SistemaTab.jsx"));
const AtendimentoTab = React.lazy(() => import("./tabs/AtendimentoTab.jsx"));
const AgendaTab = React.lazy(() => import("./tabs/AgendaTab.jsx"));
const VencimentosTab = React.lazy(() => import("./tabs/VencimentosTab.jsx"));
const ExtratoTab = React.lazy(() => import("./tabs/ExtratoTab.jsx"));
const FechamentoTab = React.lazy(() => import("./tabs/FechamentoTab.jsx"));
const NovaReservaModal = React.lazy(() =>
  import("./tabs/AgendaTab.jsx").then((m) => ({ default: m.NovaReservaModal })),
);

import {
  BairrosContext,
  C,
  CategoriasContext,
  DropoffContext,
  FONTE,
  INICIO,
  NotificacoesContext,
  STATUS_META,
  SinoNotificacoes,
  dataOperacao,
  diaPorExtenso,
  fmtDate,
  primeiroNome,
  saudacaoDoMomento,
  todayStr,
} from "./tabShared.jsx";

/* ============================= error boundary ============================= */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { erro: null };
  }
  static getDerivedStateFromError(erro) {
    return { erro };
  }
  componentDidCatch(erro, info) {
    console.error("Erro capturado pelo painel:", erro, info);
  }
  render() {
    if (this.state.erro) {
      return (
        <div
          className="min-h-screen w-full flex items-center justify-center p-6"
          style={{ background: C.bg, color: C.ink, fontFamily: FONTE }}
        >
          <div className="max-w-sm text-center">
            <AlertTriangle size={28} style={{ color: C.red, margin: "0 auto" }} />
            <div className="mt-3 font-semibold">Algo deu errado nesta tela</div>
            <p className="text-xs mt-2" style={{ color: C.inkSoft }}>
              Seus dados não foram perdidos — ficam salvos separadamente. Recarregue para continuar.
            </p>
            <button
              onClick={() => this.setState({ erro: null })}
              className="btn-press mt-4 text-sm px-4 py-2 rounded-lg"
              style={{ background: C.amber, color: C.onBrand }}
            >
              Tentar novamente
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/* ============================= animation shell ============================= */
function GlobalStyles() {
  return (
    <style>{`
      @keyframes fadeUp { from { opacity:0; transform:translateY(8px);} to {opacity:1; transform:translateY(0);} }
      @keyframes fadeIn { from { opacity:0;} to {opacity:1;} }
      @keyframes slideDown { from { opacity:0; transform:translateY(-6px);} to {opacity:1; transform:translateY(0);} }
      @keyframes shimmer { 0% { background-position:-400px 0;} 100% { background-position:400px 0;} }
      @keyframes scaleIn { from { opacity:0; transform:scale(.94) translateZ(0);} to {opacity:1; transform:scale(1) translateZ(0);} }
      * { -webkit-tap-highlight-color: transparent; }
      html, body { -webkit-font-smoothing: antialiased; overscroll-behavior-y: contain; }
      /* Letra única do app (issue #391): Inter, feita para tela; números de mesma largura
         para horários e valores ficarem alinhados em coluna. */
      body { font-family: ${FONTE}; font-variant-numeric: tabular-nums; }
      /* cores do sistema de movimento no tom do app (barra de progresso e esqueleto) — #393 */
      :root { --amber: ${C.brand}; --panel2: ${C.border}; --skeleton-base: ${C.panel2};
        /* a paleta para os componentes de ui/ (que não importam o app), issue #446 */
        --at-bg: ${C.bg}; --at-panel: ${C.panel}; --at-panel2: ${C.panel2}; --at-border: ${C.border};
        --at-ink: ${C.ink}; --at-ink-soft: ${C.inkSoft}; --at-ink-faint: ${C.inkFaint};
        --at-contorno: ${C.contorno}; --at-brand: ${C.brand}; --at-lanterna: ${C.lanterna}; }
      ::selection { background: ${C.rubro}; color: ${C.ink}; }
      /* ---- visual aprovado (issue #391) ---- */
      /* filete vermelho escuro no alto de todo cartão */
      :where(.cartao-at) { position: relative; }
      .cartao-at::before { content:""; position:absolute; top:0; left:18px; right:18px; height:1px; pointer-events:none;
        background: linear-gradient(90deg, rgba(116,13,22,0), ${C.rubro} 50%, rgba(116,13,22,0)); }
      /* topo das telas no celular: brilho vermelho escuro e a faixa escura da plotagem embaixo */
      .topo-at { background:
          radial-gradient(120% 140% at 85% 0%, rgba(116,13,22,.55) 0%, rgba(66,9,14,.22) 45%, rgba(0,0,0,0) 78%),
          #000; }
      .topo-at::after { content:""; position:absolute; left:0; right:0; bottom:-1px; height:12px; pointer-events:none;
        background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 20' preserveAspectRatio='none'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' x2='1'%3E%3Cstop offset='0' stop-color='%23740D16' stop-opacity='0'/%3E%3Cstop offset='.35' stop-color='%2342090E'/%3E%3Cstop offset='1' stop-color='%23740D16'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M0 19 C150 18 280 12 400 1 L400 9 C280 18 150 20 0 20Z' fill='url(%23g)'/%3E%3Cpath d='M60 20 C190 19 300 14 400 6' fill='none' stroke='%23FFFFFF' stroke-opacity='.22' stroke-width='.8'/%3E%3Cpath d='M200 20 C290 19 350 16 400 13 L400 20Z' fill='%23000'/%3E%3C/svg%3E") center / 100% 100% no-repeat; }
      /* dois riscos inclinados (faixas da lateral do ônibus) antes do título de um bloco */
      .riscos-at { display:inline-flex; gap:3px; margin-right:8px; flex-shrink:0; }
      .riscos-at i { width:4px; height:12px; border-radius:1px; background:${C.rubro}; transform:skewX(-24deg); }
      .riscos-at i + i { background:${C.rubro2}; }
      /* barra de baixo flutuante: a luz vinho desliza até a tela tocada */
      .barra-at { background: rgba(17,13,13,.9); backdrop-filter: blur(16px) saturate(1.3); -webkit-backdrop-filter: blur(16px) saturate(1.3);
        box-shadow: inset 0 0 0 1px rgba(255,255,255,.06), 0 18px 40px -12px #000; }
      .barra-at-base { left:10px; right:10px; bottom:max(10px, env(safe-area-inset-bottom)); height:68px; padding:6px;
        border-radius:22px; transition: left .3s cubic-bezier(.2,0,0,1), right .3s cubic-bezier(.2,0,0,1),
        bottom .3s cubic-bezier(.2,0,0,1), height .3s cubic-bezier(.2,0,0,1), border-radius .3s cubic-bezier(.2,0,0,1),
        background-color .3s ease, box-shadow .3s ease; }
      /* encaixada (telas de trabalho, issue #393): lisa no rodapé, linha fina em cima */
      .barra-docada { left:0; right:0; bottom:0; height:calc(62px + env(safe-area-inset-bottom)); border-radius:0;
        padding:0 4px env(safe-area-inset-bottom); background:${C.panel}; box-shadow: inset 0 1px 0 0 ${C.panel2}; }
      .topo-liso { background:${C.bg}; box-shadow: inset 0 -1px 0 0 ${C.panel2}; }
      .barra-at-luz { transition: transform .26s cubic-bezier(.2,0,0,1), opacity .2s ease;
        background: linear-gradient(180deg, ${C.rubro2}, ${C.rubro3});
        box-shadow: inset 0 0 0 1px rgba(116,13,22,.9), inset 0 -2px 0 0 ${C.rubro}; }
      .barra-at-item { transition: color .16s ease, transform .12s cubic-bezier(.2,0,0,1); }
      .barra-at-item:active { transform: scale(.92); }
      /* cartão que leva a outra tela: afunda um pouco ao toque */
      .toque-at { transition: transform .12s cubic-bezier(.2,0,0,1), border-color .18s ease, filter .12s ease; }
      .toque-at:active { transform: scale(.97); filter: brightness(.96); }
      /* seletor Ida/Volta da Agenda: só o texto e um traço vermelho embaixo do escolhido */
      .seletor-at-traco { transition: left .26s cubic-bezier(.2,0,0,1); }
      button, a, select, input { touch-action: manipulation; }
      .anim-fadeUp { animation: fadeUp .32s cubic-bezier(.16,1,.3,1) backwards; }
      .anim-fadeIn { animation: fadeIn .24s cubic-bezier(.16,1,.3,1) backwards; }
      .anim-pop { animation: scaleIn .28s cubic-bezier(.16,1,.3,1) backwards; }
      .anim-slideDown { animation: slideDown .2s cubic-bezier(.16,1,.3,1) backwards; }
      /* "backwards" e sem will-change (issue #393): depois de entrar, a tela não fica com transform/opacity
         preso — senão as janelas "fixed" de dentro dela ficam abaixo da barra de baixo e do "+" */
      .stagger > * { animation: fadeUp .3s cubic-bezier(.16,1,.3,1) backwards; }
      .stagger > *:nth-child(1){animation-delay:.01s} .stagger > *:nth-child(2){animation-delay:.04s}
      .stagger > *:nth-child(3){animation-delay:.07s} .stagger > *:nth-child(n+4){animation-delay:.1s}
      .skel { position:relative; overflow:hidden; background:${C.panel2}; }
      .skel::after { content:""; position:absolute; inset:0; transform:translateX(-100%);
        background:linear-gradient(90deg, transparent, rgba(255,255,255,.06), transparent); animation: shimmer 1.4s infinite; }
      .btn-press { transition: transform .1s cubic-bezier(.16,1,.3,1), filter .1s ease, background-color .15s ease; }
      .btn-press:active { transform: scale(.96); filter:brightness(.94); }
      .row-hover { transition: background-color .15s ease, transform .15s cubic-bezier(.16,1,.3,1); }
      .tab-btn { transition: background-color .16s ease, color .16s ease, transform .12s cubic-bezier(.16,1,.3,1); }
      .bar-fill { transition: width .45s cubic-bezier(.16,1,.3,1); }
      /* caixa de embarque: SEM transição de cor/borda — o preenchimento
         tem de aparecer no mesmo frame do toque. Só um micro-press. */
      .check-fast { transition: transform .07s ease; }
      .check-fast:active { transform: scale(.9); }
      .pulse-dot { animation: pulseDot 1.6s ease-in-out infinite; }
      @keyframes pulseDot { 0%,100% { opacity:1; } 50% { opacity:.35; } }
      ::-webkit-scrollbar { width:8px; height:8px; }
      ::-webkit-scrollbar-thumb { background:${C.border}; border-radius:8px; }
      ::-webkit-scrollbar-thumb:hover { background:${C.brandDim}; }
      ::selection { background:${C.brand}; color:#fff; }
      body { background:${C.bg}; }
      /* auditoria (issue #397): saíram a estrada, o ônibus e as faíscas animados do visual antigo,
         e o cartão que subia ao passar o mouse (efeito sem função em todo cartão) */
      .safe-bottom { padding-bottom: max(0.5rem, env(safe-area-inset-bottom)); }
      @media (max-width: 640px) {
        /* Só em campo de formulário — cresce pra um alvo de toque melhor
           sem distorcer nada (um select/input já é largo por natureza).
           Botão NÃO entra aqui: teria que valer pra um ícone de 16px do
           mesmo jeito que pro botão "Confirmar reserva", e um min-height
           sozinho (sem min-width) só deixa o ícone esticado — virava um
           retângulo de 26×42 em vez de um quadrado compacto. */
        select, input, textarea { min-height: 42px; }
        /* Corrige o zoom automático do Safari/iOS: ele aumenta o zoom da
           página sozinho ao focar em qualquer campo com fonte < 16px —
           os componentes usam text-sm (14px) por padrão. */
        select, input, textarea { font-size: 16px !important; }
      }
      /* Movimento: a preferência efetiva vive em html[data-motion] (lib/motion.js).
         "off" desliga tudo. Enquanto o JS não resolve, o @media abaixo é a
         rede de segurança para quem tem "reduzir movimento" no sistema. */
      html[data-motion="off"] *, html[data-motion="off"] *::before, html[data-motion="off"] *::after {
        animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
      html[data-motion="off"] .pulse-dot { animation: none !important; }
      /* .anim-fadeIn envolve o conteúdo de TODA aba (Atendimento, Agenda, Lista,
         Financeiro, Gestão...) e .anim-fadeUp/.anim-pop/.anim-slideDown/
         .stagger entram cards e listas — reduzir a duração pra ~0 (regra
         acima) não é suficiente em alguns motores móveis: a camada composta
         em will-change pode ficar presa no frame inicial (opacity:0) sem
         repintar, "sumindo" com o conteúdo real. animation:none remove
         de vez o risco — o elemento nasce no estado final, sem keyframe. */
      html[data-motion="off"] :is(.anim-fadeUp,.anim-fadeIn,.anim-pop,.anim-slideDown,.stagger > *) {
        animation: none !important; will-change: auto !important; }
      @media (prefers-reduced-motion: reduce) {
        html:not([data-motion]) *, html:not([data-motion]) *::before, html:not([data-motion]) *::after {
          animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
        html:not([data-motion]) :is(.anim-fadeUp,.anim-fadeIn,.anim-pop,.anim-slideDown,.stagger > *) {
          animation: none !important; will-change: auto !important; }
      }
    `}</style>
  );
}

/* ===================== IDENTIDADE ARITUR =============================
 * Artes oficiais enviadas pelo dono (2026-11-13, issue #391), em frontend/public/brand/:
 * `emblema-at.webp` = só o AT da logo de fundo escuro (T prateado), para o topo das telas;
 * `logo-fundo-escuro.webp` / `logo-fundo-claro.webp` = a logo inteira (AT, AriTur,
 * TRANSPORTES e o slogan — o slogan já faz parte da logo, não repetir ao lado);
 * `capa-inicio.webp` = a imagem do Início. Os PNG originais ficam junto, como matriz.
 */
// O AT direto no fundo escuro, sem o selo branco (pedido do dono na simulação v16).
function AriturMark({ size = 42 }) {
  return (
    <img
      data-testid="logo-aritur"
      src="/brand/emblema-at.webp"
      alt="AriTur"
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        display: "block",
        objectFit: "contain",
        filter: "drop-shadow(0 4px 10px rgba(0,0,0,.6))",
      }}
    />
  );
}

// Lateral do computador: a logo inteira de fundo escuro (já traz o slogan).
function AriturLogo() {
  return (
    <img
      src="/brand/logo-fundo-escuro.webp"
      alt="AriTur Transportes — Conectando destinos, cuidando de cada viagem"
      width={560}
      height={542}
      style={{ width: 168, height: "auto", display: "block", margin: "0 auto" }}
    />
  );
}

/* Camada de FX dos heros: um ônibus preto/vermelho atravessando devagar a
   faixa + faíscas. A estrada e o brilho que respiram vêm do CSS de
   `.aritur-hero` (::before / ::after). Tudo desligado em reduced-motion. */
function termoParaData(termo) {
  const t = (termo || "").trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const [, y, mo, d] = m;
    return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (m) {
    const d = m[1].padStart(2, "0");
    const mo = m[2].padStart(2, "0");
    let y = m[3] || String(new Date().getFullYear());
    if (y.length === 2) y = `20${y}`;
    if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return null;
    return `${y}-${mo}-${d}`;
  }
  return null;
}

// Telas / funcionalidades navegáveis pela busca (respeita o papel via NAV).
const DESTINOS_BUSCA = [
  { tab: "dashboard", label: "Início", termos: "visão geral indicadores gráficos dashboard" },
  { tab: "agenda", label: "Agenda de viagens", termos: "viagens dia pendentes confirmar" },
  {
    tab: "lista",
    label: "Rota",
    termos:
      "lista do dia embarque desembarque motorista rota volta pirapemas cantanhede buscar em casa",
  },
  { tab: "financeiro", label: "Financeiro", termos: "caixa receita despesa lucro lançamento" },
  {
    tab: "financeiro",
    sub: "contas_receber",
    label: "Contas a receber",
    termos: "cobrança pendente devendo whatsapp pagamento",
  },
  {
    tab: "gestao",
    sub: "resultado",
    label: "Gestão Operacional",
    termos: "resultado líquido dre margem empresarial",
  },
  {
    tab: "gestao",
    sub: "recorrentes",
    label: "Custos recorrentes",
    termos: "salário pró-labore imposto seguro ipva depreciação automação",
  },
  {
    tab: "passageiros",
    label: "Passageiros / CRM",
    termos: "clientes histórico contatos telefone",
  },
  { tab: "operacao", label: "Operação — combustível", termos: "abastecimento km consumo veículo" },
  {
    tab: "fechamento",
    label: "Fechamento do mês (contador)",
    termos: "fechamento mês contador dre resultado relatório notas imposto",
  },
  {
    tab: "extrato",
    label: "Extrato do banco (conferência)",
    termos: "extrato banco ofx csv conciliação conferir infinitepay pix",
  },
  {
    tab: "vencimentos",
    label: "Vencimentos e imposto (DAS)",
    termos: "imposto das simples ipva seguro licenciamento vistoria parcela cnh vencimento",
  },
  {
    tab: "operacao",
    label: "Manutenção preventiva",
    termos: "troca óleo revisão preventiva veículo",
  },
  {
    tab: "sistema",
    label: "Sistema — preços e rotas",
    termos: "pontos valores horários bairros trechos cidades pix",
    deepLink: { secao: "precos" },
  },
  {
    tab: "sistema",
    label: "Sistema — equipe",
    termos: "usuários sócios senha acesso equipe",
    deepLink: { secao: "equipe" },
  },
  {
    tab: "sistema",
    label: "Backup completo",
    termos: "exportar json csv excel pdf cópia dados diagnóstico",
    deepLink: { secao: "dados" },
  },
  {
    tab: "atendimento",
    label: "Atendimento WhatsApp",
    termos: "conversas fila chatwoot bot whatsapp perguntas sombra atendente",
  },
];

function normalizaBusca(s) {
  return (s || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

// Botão de ações rápidas — flutua no canto inferior direito (acima da
// barra de navegação no celular), disponível em todas as telas. Abre um
// menuzinho com Buscar / Agendar / Hoje.
function FabItem({ icon: Icon, label, onClick, accent = C.panel }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="btn-press flex items-center gap-2 rounded-full border pl-3 pr-4 py-2 text-sm font-medium"
      style={{
        background: accent,
        borderColor: C.border,
        color: C.ink,
        boxShadow: "0 2px 10px rgba(0,0,0,.35)",
      }}
    >
      <Icon size={16} />
      {label}
    </button>
  );
}

// Botão principal da tela (crítica de design, issue #393): escrito, vermelho, ao alcance do
// polegar. "+ Reserva" na Agenda e na Lista; "+ Lançar" no Financeiro. No Início continua o "+"
// de ações rápidas (#391).
function FabPrincipal({ rotulo, aria, onClick, soCelular = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={aria}
      className={`btn-press fixed z-30 right-4 md:right-6 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-6 ${soCelular ? "flex sm:hidden" : "flex"} items-center gap-2 h-[52px] pl-4 pr-5 rounded-2xl text-[15px] font-bold anim-pop`}
      style={{
        background: C.brand,
        color: C.onBrand,
        boxShadow: "0 12px 26px -10px rgba(215,10,32,.7), inset 0 1px 0 rgba(255,255,255,.16)",
      }}
    >
      <Plus size={19} strokeWidth={2.6} /> {rotulo}
    </button>
  );
}

function QuickActionsFab({
  onBuscar,
  onAgendar,
  onHoje,
  mostrarHoje,
  podeAgendar,
  onAssistente,
  onPendencias,
  pendencias = 0,
  noInicio = false,
}) {
  const [aberto, setAberto] = useState(false);
  const fechar = () => setAberto(false);
  return (
    <>
      {aberto && (
        <button
          type="button"
          aria-label="Fechar ações rápidas"
          className="fixed inset-0 z-30"
          style={{ background: "rgba(0,0,0,.25)" }}
          onClick={fechar}
        />
      )}
      <div
        style={{
          "--fab-bottom": noInicio
            ? "calc(92px + env(safe-area-inset-bottom))"
            : "calc(76px + env(safe-area-inset-bottom))",
          transition: "bottom .3s cubic-bezier(.2,0,0,1)",
        }}
        className="fixed z-30 flex flex-col items-end gap-2.5 right-4 md:right-6 bottom-[var(--fab-bottom)] md:bottom-6"
      >
        {aberto && (
          <div className="flex flex-col items-end gap-2.5 anim-fadeUp">
            {/* atalhos em todas as telas (dono, 12/11 — issue #353) */}
            {onAssistente && (
              <FabItem
                icon={Sparkles}
                label="Assistente"
                onClick={() => {
                  onAssistente();
                  fechar();
                }}
              />
            )}
            {onPendencias && (
              <FabItem
                icon={Inbox}
                label={pendencias > 0 ? `Pendências (${pendencias})` : "Pendências"}
                onClick={() => {
                  onPendencias();
                  fechar();
                }}
              />
            )}
            {mostrarHoje && (
              <FabItem
                icon={Calendar}
                label="Ir para hoje"
                onClick={() => {
                  onHoje();
                  fechar();
                }}
              />
            )}
            {podeAgendar && (
              <FabItem
                icon={Plus}
                label="Agendar passagem"
                onClick={() => {
                  onAgendar();
                  fechar();
                }}
              />
            )}
            <FabItem
              icon={Search}
              label="Buscar"
              onClick={() => {
                onBuscar();
                fechar();
              }}
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => setAberto((v) => !v)}
          aria-label="Ações rápidas"
          aria-expanded={aberto}
          className="btn-press rounded-2xl flex items-center justify-center"
          style={{
            width: 54,
            height: 54,
            background: C.brand,
            color: C.onBrand,
            boxShadow: "0 12px 28px -10px rgba(215,10,32,.85), inset 0 1px 0 rgba(255,255,255,.18)",
          }}
        >
          <Plus
            size={24}
            style={{
              transform: aberto ? "rotate(45deg)" : "none",
              transition: "transform .22s cubic-bezier(.2,0,0,1)",
            }}
          />
        </button>
      </div>
    </>
  );
}

function GrupoResultados({ titulo, children }) {
  return (
    <div className="mb-3">
      <div className="px-3 py-1 text-[12px] font-semibold" style={{ color: C.inkFaint }}>
        {titulo}
      </div>
      {children}
    </div>
  );
}

function ItemResultado({ icon: Icon, titulo, sub, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="row-hover w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left"
      style={{ color: C.ink }}
    >
      <span
        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
        style={{ background: C.panel2, color: C.inkSoft }}
      >
        <Icon size={15} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm break-words">{titulo}</span>
        {sub && (
          <span className="block text-xs break-words" style={{ color: C.inkFaint }}>
            {sub}
          </span>
        )}
      </span>
    </button>
  );
}

function GlobalSearchOverlay({ onClose, onNavigate, navIds }) {
  const [termo, setTermo] = useState("");
  const { passageiros, reservas, loading, error } = useGlobalSearch(termo);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const t = termo.trim();
  const dataAlvo = termoParaData(t);
  const nt = normalizaBusca(t);
  const destinos =
    t.length >= 2
      ? DESTINOS_BUSCA.filter(
          (d) =>
            navIds.includes(d.tab) &&
            (normalizaBusca(d.label).includes(nt) || normalizaBusca(d.termos).includes(nt)),
        ).slice(0, 6)
      : [];

  const temResultado =
    passageiros.length > 0 || reservas.length > 0 || !!dataAlvo || destinos.length > 0;

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center"
      style={{ background: "rgba(0,0,0,.55)" }}
      onClick={onClose}
    >
      <div
        className="anim-pop w-full m-3 rounded-2xl border overflow-hidden"
        style={{
          maxWidth: 560,
          marginTop: "max(0.75rem, env(safe-area-inset-top))",
          background: C.panel,
          borderColor: C.border,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-2 px-4 border-b"
          style={{ borderColor: C.border, height: 52 }}
        >
          <Search size={17} style={{ color: C.inkFaint }} className="shrink-0" />
          <input
            ref={inputRef}
            value={termo}
            onChange={(e) => setTermo(e.target.value)}
            placeholder="Buscar passageiro, telefone, reserva, data, tela…"
            className="flex-1 bg-transparent outline-none text-sm"
            style={{ color: C.ink }}
          />
          {loading && (
            <RefreshCw size={14} className="pulse-dot shrink-0" style={{ color: C.inkFaint }} />
          )}
          <button
            type="button"
            onClick={onClose}
            className="btn-press shrink-0 text-xs px-2 py-1 rounded-md"
            style={{ color: C.inkFaint }}
          >
            Esc
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto py-2">
          {error && (
            <div className="px-4 py-3 text-xs" style={{ color: C.red }}>
              Não foi possível buscar agora. Tente de novo.
            </div>
          )}

          {t.length < 2 && (
            <div className="px-4 py-6 text-center text-xs" style={{ color: C.inkFaint }}>
              Digite ao menos 2 caracteres. Ex.: nome do passageiro, telefone, “05/09”,
              “financeiro”.
            </div>
          )}

          {t.length >= 2 && !loading && !temResultado && (
            <div className="px-4 py-6 text-center text-xs" style={{ color: C.inkFaint }}>
              Nada encontrado para “{t}”.
            </div>
          )}

          {dataAlvo && (
            <GrupoResultados titulo="Viagens">
              <ItemResultado
                icon={Calendar}
                titulo={`Agenda de ${fmtDate(dataAlvo)}`}
                sub="Ver viagens e reservas do dia"
                onClick={() =>
                  onNavigate({ tab: "agenda", deepLink: { kind: "data", data: dataAlvo } })
                }
              />
              <ItemResultado
                icon={Route}
                titulo={`Rota — ${fmtDate(dataAlvo)}`}
                sub="Embarque da Volta e desembarque"
                onClick={() =>
                  onNavigate({ tab: "lista", deepLink: { kind: "data", data: dataAlvo } })
                }
              />
            </GrupoResultados>
          )}

          {passageiros.length > 0 && (
            <GrupoResultados titulo="Passageiros">
              {passageiros.map((c) => (
                <ItemResultado
                  key={c.id}
                  icon={Users}
                  titulo={c.name}
                  sub={[c.phone, c.default_neighborhood].filter(Boolean).join(" · ")}
                  onClick={() =>
                    onNavigate({
                      tab: "passageiros",
                      deepLink: { kind: "passageiro", termo: c.name || c.phone },
                    })
                  }
                />
              ))}
            </GrupoResultados>
          )}

          {reservas.length > 0 && (
            <GrupoResultados titulo="Reservas">
              {reservas.map((r) => {
                const meta = STATUS_META[r.status] || {};
                const quando = r.data ? fmtDate(r.data) : "sem data";
                const dir = r.direcao === "ida" ? "Ida" : r.direcao === "volta" ? "Volta" : r.tipo;
                return (
                  <ItemResultado
                    key={r.id}
                    icon={Bus}
                    titulo={`${r.nome || "—"} · ${quando} · ${dir}`}
                    sub={`${meta.emoji || ""} ${meta.label || r.status} · ${r.telefone || ""}`}
                    onClick={() =>
                      onNavigate({
                        tab: r.data ? "lista" : "agenda",
                        deepLink: { kind: "data", data: r.data, reservaId: r.id },
                      })
                    }
                  />
                );
              })}
            </GrupoResultados>
          )}

          {destinos.length > 0 && (
            <GrupoResultados titulo="Ir para">
              {destinos.map((d) => (
                <ItemResultado
                  key={d.label}
                  icon={ArrowRight}
                  titulo={d.label}
                  onClick={() =>
                    onNavigate({
                      tab: d.tab,
                      deepLink: d.sub ? { kind: "subview", sub: d.sub } : d.deepLink,
                    })
                  }
                />
              ))}
            </GrupoResultados>
          )}
        </div>
      </div>
    </div>
  );
}

/* Skeletons por aba: ../ui/skeletons/TabSkeleton.jsx (sistema de motion, issue #2). */

/* ============================= shared UI ============================= */
function useLazyTab(tab) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    const t = setTimeout(() => setReady(true), 220);
    return () => clearTimeout(t);
  }, [tab]);
  return ready;
}

const JANELA_PASSADO = 45;
const JANELA_FUTURO = 90;

// Quais papéis enxergam cada aba. O RLS do banco já barra os DADOS (um
// motorista que abrisse Financeiro só via erro de permissão); isto é só
// navegação — esconde o que a pessoa não usa. `admin` vê tudo.
const TAB_ROLES = {
  atendimento: ["admin", "atendente"],
  agenda: ["admin", "atendente", "motorista", "financeiro"],
  lista: ["admin", "atendente", "motorista", "financeiro"],
  passageiros: ["admin", "atendente", "financeiro"],
  pendencias: ["admin", "atendente"],
  // janelas do Atendimento (issue #360)
  para_lancar: ["admin", "atendente"],
  bot: ["admin", "atendente"],
  assistente: ["admin", "atendente", "financeiro"],
  financeiro: ["admin"],
  gestao: ["admin"],
  operacao: ["admin"],
  vencimentos: ["admin"],
  extrato: ["admin"],
  fechamento: ["admin"],
  dashboard: ["admin"],
  sistema: ["admin"],
};

// Ordem da barra lateral (pedido do dono): primeiro o dia a dia
// (Dashboard, Agenda, Lista, Financeiro, Gestão), depois os cadastros, e o
// fila de atendimento do WhatsApp ("Atendimento") por último.
const NAV_ITENS = [
  { id: "dashboard", label: "Início", icon: LayoutDashboard, grupo: "Principal" },
  { id: "agenda", label: "Agenda", icon: Calendar, grupo: "Operação" },
  // "Rota" (issue #411): o embarque da Volta em Pirapemas/Cantanhede e o desembarque anotado
  { id: "lista", label: "Rota", icon: Route, grupo: "Operação" },
  // Atendimento na barra do celular (dono, 12/11 — issue #353); o Bloco de notas saiu (issue #428)
  { id: "atendimento", label: "Atendimento", icon: MessageCircle, grupo: "Atendimento" },
  // Financeiro + Gestão + Operação numa tela só, com abas no topo (issue #360, SubAbas.jsx)
  { id: "financeiro", label: "Gestão", icon: Landmark, grupo: "Financeiro" },
  { id: "passageiros", label: "Passageiros", icon: Users, grupo: "Clientes" },
  { id: "sistema", label: "Sistema", icon: ShieldCheck, grupo: "Administração" },
  // Pendências fica dentro do Atendimento (aba no topo, issue #360)
  { id: "assistente", label: "Assistente", icon: Sparkles, grupo: "Atendimento" },
];
const NAV_GRUPOS = [
  "Principal",
  "Operação",
  "Financeiro",
  "Clientes",
  "Frota",
  "Administração",
  "Atendimento",
];

// Navegação inferior (celular). Muitas abas não cabem numa linha só —
// mostra as principais + "Mais" numa folha. A aba ativa sempre aparece
// na barra, mesmo que normalmente estivesse em "Mais".
function MobileNavItem({ n, active, badge, onClick, docada = false }) {
  const Icon = n.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className="barra-at-item relative z-10 flex flex-col items-center justify-center gap-1 min-w-0 h-full"
      style={{ color: active ? C.ink : docada ? C.inkFaint : C.inkSoft }}
    >
      <span className="relative flex items-center justify-center" style={{ minHeight: 21 }}>
        <Icon size={21} style={{ color: active && !docada ? "#FF6367" : "currentColor" }} />
        {badge > 0 && (
          <span
            className="absolute -top-2 -right-3 min-w-[17px] h-[17px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center"
            style={{
              background: C.brand,
              color: "#fff",
              pointerEvents: "none",
              boxShadow: `0 0 0 2px ${docada ? C.panel : "#110D0D"}`,
            }}
          >
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </span>
      <span
        className="text-[10px] min-[360px]:text-[11px] tracking-[-0.02em] min-[360px]:tracking-normal leading-none truncate max-w-full px-0.5"
        style={{ fontWeight: active ? 700 : 500 }}
      >
        {n.label}
      </span>
    </button>
  );
}

// O "⋯" do topo do celular (issue #446): uma folha que sobe de baixo, como as outras do app —
// perto do polegar, com entrada e saída animadas, Esc e o foco de volta no botão. Em cima, quem
// está conectado; no meio, as telas que não cabem na barra, uma por linha com o que cada uma faz;
// embaixo, "Sair da conta", discreto e com confirmação (um toque errado não desloga o celular).
const PAPEIS = {
  admin: "Administrador",
  atendente: "Atendimento",
  financeiro: "Financeiro",
  motorista: "Motorista",
};
const O_QUE_CADA_TELA_FAZ = {
  passageiros: "Grupos, fichas e quem sumiu",
  sistema: "Preços, bot, equipe e backup",
  assistente: "Peça por texto ou voz",
};
function MaisTelas({ aberta, onFechar, telas, tab, badgeDe, onEscolher, onSair, perfil }) {
  const [confirmandoSaida, setConfirmandoSaida] = useState(false);
  const fechar = () => {
    setConfirmandoSaida(false);
    onFechar();
  };
  const nome = String(perfil?.name ?? "").trim();
  const iniciais =
    nome
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join("")
      .toUpperCase() || "?";
  return (
    <FolhaDeBaixo aberta={aberta} onFechar={fechar} testId="folha-mais">
      <div className="flex items-center gap-3 px-2.5 pb-3">
        <span
          aria-hidden="true"
          className="w-10 h-10 rounded-full flex items-center justify-center text-[14px] font-semibold shrink-0"
          style={{ background: C.border, color: C.ink }}
        >
          {iniciais}
        </span>
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold truncate" style={{ color: C.ink }}>
            {nome || "Conectado"}
          </span>
          <span className="block text-[12.5px]" style={{ color: C.inkSoft }}>
            {PAPEIS[perfil?.role] ?? "Equipe AriTur"}
          </span>
        </span>
      </div>
      <nav aria-label="Mais telas" className="border-t pt-1.5" style={{ borderColor: C.border }}>
        {telas.map((n, i) => {
          const Icon = n.icon;
          const atual = tab === n.id;
          const badge = badgeDe(n.id);
          return (
            <button
              key={n.id}
              type="button"
              data-foco-inicial={i === 0 ? true : undefined}
              aria-current={atual ? "page" : undefined}
              // o nome da tela (e quantos avisos) — a frase de baixo é só ajuda visual
              aria-label={badge > 0 ? `${n.label} ${badge}` : n.label}
              onClick={() => {
                setConfirmandoSaida(false);
                onEscolher(n.id);
              }}
              className="btn-press w-full grid items-center gap-3 min-h-[60px] px-2.5 rounded-2xl text-left"
              style={{
                gridTemplateColumns: "36px minmax(0,1fr) auto",
                background: atual ? C.panel2 : "transparent",
              }}
            >
              <span
                aria-hidden="true"
                className="w-9 h-9 rounded-[10px] flex items-center justify-center"
                style={{ background: atual ? C.rubro2 : C.panel2, color: C.ink }}
              >
                <Icon size={18} />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold" style={{ color: C.ink }}>
                  {n.label}
                </span>
                {O_QUE_CADA_TELA_FAZ[n.id] && (
                  <span className="block text-[12.5px] truncate" style={{ color: C.inkSoft }}>
                    {O_QUE_CADA_TELA_FAZ[n.id]}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-1.5" style={{ color: C.inkFaint }}>
                {badge > 0 && (
                  <span
                    className="min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center"
                    style={{ background: C.brand, color: "#fff" }}
                  >
                    {badge}
                  </span>
                )}
                {atual ? (
                  <span className="text-[12px]">aberta</span>
                ) : (
                  <ChevronRight size={17} aria-hidden="true" />
                )}
              </span>
            </button>
          );
        })}
      </nav>
      <div className="border-t mt-1.5 pt-1.5 px-0.5" style={{ borderColor: C.border }}>
        {confirmandoSaida ? (
          <div className="grid gap-2 px-2 py-1.5" role="group" aria-label="Confirmar saída">
            <p className="text-[13.5px]" style={{ color: C.inkSoft }}>
              Sair da conta neste aparelho? Para voltar, é preciso o e-mail e a senha.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmandoSaida(false)}
                className="btn-press min-h-[46px] rounded-2xl text-[14.5px] font-semibold"
                style={{ background: C.border, color: C.ink }}
              >
                Ficar
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmandoSaida(false);
                  onSair();
                }}
                className="btn-press min-h-[46px] rounded-2xl text-[14.5px] font-semibold"
                style={{ background: C.brand, color: "#fff" }}
              >
                Sair
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmandoSaida(true)}
            className="btn-press w-full flex items-center gap-3 min-h-[48px] px-3 rounded-2xl text-[15px] text-left"
            style={{ color: C.brandText }}
          >
            <LogOut size={18} /> Sair da conta
          </button>
        )}
      </div>
    </FolhaDeBaixo>
  );
}

// Barra de baixo com cinco telas. No Início ela flutua com a luz vinho deslizando (issue #391,
// o dono quer o Início como está); nas telas de trabalho encaixa no rodapé, lisa, com um traço
// vermelho em cima do item atual (crítica de design, issue #393). A troca é animada.
// O resto (Passageiros, Sistema, Assistente) e "Sair" ficam no "Mais" do topo.
function MobileNav({
  nav,
  tab,
  onSelect,
  pendentesCount,
  pendenciasCount = 0,
  maisAberto,
  setMaisAberto,
  onSair,
  perfil = null,
  docada = false,
}) {
  const badgeDe = (id) =>
    id === "agenda" ? pendentesCount : id === "atendimento" ? pendenciasCount : 0;
  const LIMITE = 5;
  let visiveis = nav;
  let extras = [];
  if (nav.length > LIMITE) {
    visiveis = nav.slice(0, LIMITE);
    extras = nav.slice(LIMITE);
    // a barra fica sempre igual (auditoria, issue #397): a tela aberta pelo "Mais" não toma o lugar
    // da Gestão nem aparece com o nome cortado; o topo já diz qual é a tela.
  }
  const escolher = (id) => {
    onSelect(id);
    setMaisAberto(false);
  };
  const colunas = visiveis.length;
  const indiceAtivo = visiveis.findIndex((n) => n.id === tab);
  return (
    <>
      <MaisTelas
        aberta={maisAberto}
        onFechar={() => setMaisAberto(false)}
        telas={extras}
        tab={tab}
        badgeDe={badgeDe}
        onEscolher={escolher}
        onSair={onSair}
        perfil={perfil}
      />
      <nav
        aria-label="Menu"
        data-testid="barra-de-baixo"
        data-docada={docada ? "1" : "0"}
        className={`md:hidden fixed z-20 barra-at-base ${docada ? "barra-docada" : "barra-at"}`}
      >
        <div
          className="relative h-full grid"
          style={{ gridTemplateColumns: `repeat(${colunas}, minmax(0, 1fr))` }}
        >
          {/* a luz vinho desliza até a tela tocada: no Início ocupa o item inteiro; encaixada nas
              telas de trabalho, vira uma pílula atrás do ícone (visual v18, issue #446) */}
          {indiceAtivo >= 0 && (
            <span
              aria-hidden="true"
              data-testid="luz-da-barra"
              className="absolute left-0 flex justify-center"
              style={{
                top: docada ? 7 : 0,
                height: docada ? 30 : "100%",
                width: `${100 / colunas}%`,
                transform: `translateX(${indiceAtivo * 100}%)`,
                transition:
                  "transform .26s cubic-bezier(.2,0,0,1), top .26s cubic-bezier(.2,0,0,1), height .26s cubic-bezier(.2,0,0,1)",
              }}
            >
              <span
                className="barra-at-luz block h-full"
                style={{
                  width: docada ? 56 : "100%",
                  borderRadius: docada ? 15 : 16,
                  transition:
                    "width .26s cubic-bezier(.2,0,0,1), border-radius .26s cubic-bezier(.2,0,0,1)",
                }}
              />
            </span>
          )}
          {visiveis.map((n) => (
            <MobileNavItem
              key={n.id}
              n={n}
              active={tab === n.id}
              badge={badgeDe(n.id)}
              onClick={() => escolher(n.id)}
              docada={docada}
            />
          ))}
        </div>
      </nav>
    </>
  );
}

const CHAVE_ABA = "aritur:aba-ao-atualizar";
// só lê aqui (o React pode chamar duas vezes); a chave é apagada depois de montar
function abaInicial() {
  try {
    return sessionStorage.getItem(CHAVE_ABA) || "agenda";
  } catch {
    return "agenda"; // sem armazenamento: abre na Agenda
  }
}

function AppInner() {
  // A fonte (Inter) é carregada no index.html — vale também para a tela de login.
  const { profile, signOut } = useAuth();
  const { abrir: abrirAssistente } = useAbrirAssistente();
  const role = profile?.role ?? null;
  // o app abre na Agenda (dono, 12/11 — issue #353); depois de "puxar para
  // atualizar", volta na aba em que estava
  const [tab, setTab] = useState(abaInicial);
  useEffect(() => {
    try {
      sessionStorage.removeItem(CHAVE_ABA);
    } catch {
      /* sem armazenamento */
    }
  }, []);
  const [buscaAberta, setBuscaAberta] = useState(false);
  // folha "Mais" do celular: aberta pelo botão do topo (issue #391)
  const [maisAberto, setMaisAberto] = useState(false);
  // a altura do topo do celular vira --topo-h: as abas Ida/Volta e as faixas dos pontos da Agenda
  // grudam logo abaixo dele (issue #446). No computador o topo some e a altura é 0.
  const topoRef = useRef(null);
  useEffect(() => {
    const el = topoRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const medir = () =>
      document.documentElement.style.setProperty("--topo-h", `${el.offsetHeight}px`);
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // contagem nas abas do Atendimento (aguardando resposta, prontas para lançar) — issue #393
  const [contagensAtendimento, setContagensAtendimento] = useState({});
  // "+ Lançar" do Financeiro: abre o formulário mesmo que a tela ainda esteja carregando
  const [pedidoLancar, setPedidoLancar] = useState(null);
  const [agendarAberto, setAgendarAberto] = useState(false);
  // "Encomenda" no formulário de nova reserva abre o da encomenda na Agenda (issue #399)
  const [pedidoEncomenda, setPedidoEncomenda] = useState(null);
  // preenchimento vindo do endereço de costume do passageiro (#228)
  const [agendarInicial, setAgendarInicial] = useState(null);
  const [agendou, setAgendou] = useState("");
  // deep-link da busca global: leva a aba destino a pré-selecionar data /
  // pré-preencher o filtro. `at` força o efeito a rodar de novo mesmo se
  // o alvo repetir.
  const [deepLink, setDeepLink] = useState(null);

  // Rede de segurança para a Agenda nunca aparecer vazia num dia ainda sem
  // reserva (o trabalho de fato é do pg_cron `ensure-upcoming-trips`).
  useEnsureTrips(30);

  // --- Reservas: fonte de verdade = Postgres (janela + realtime) --------
  const janela = useMemo(
    () => ({ from: dataOperacao(-JANELA_PASSADO), to: dataOperacao(JANELA_FUTURO) }),
    [],
  );
  const R = useReservationsWindow(janela.from, janela.to);
  const reservas = R.reservations;

  // --- tudo no Postgres agora ------------------------------------------
  const cfgSettings = useSettings();
  const { defaultVehicle } = useVehicles();
  const cfg = useRouteConfig();
  const categorias = useExpenseCategories();
  const bairros = useNeighborhoodPricing();
  const dropoff = useDropoffAreas();
  const modoAtendimento = cfgSettings.attendanceMode;
  const capacidadeAtiva = defaultVehicle?.capacity ?? 31;
  // vagas de cada viagem (ônibus 31, van reserva 15 num dia escolhido na Operação — issue #408)
  const { capacidadeDe } = useViagensDoPeriodo(defaultVehicle);
  const trips = cfg.trips;

  const usuario = profile?.name || "—";

  const NAV = useMemo(
    () => NAV_ITENS.filter((n) => (TAB_ROLES[n.id] ?? []).includes(role)),
    [role],
  );
  // todas as telas que o papel pode abrir (as do menu e as abas dos grupos)
  const TELAS = useMemo(
    () => Object.keys(TAB_ROLES).filter((id) => TAB_ROLES[id].includes(role)),
    [role],
  );
  const tabPermitida = TELAS.includes(tab);
  // tela dentro de um grupo acende o item do grupo no menu (issue #360)
  const grupoAtual = grupoDaTela(tab);
  const navAtiva = grupoAtual?.nav ?? tab;
  // o Início fica como o dono aprovou (#391); o resto segue a crítica de design (#393)
  const noInicio = tab === "dashboard";
  // título do topo no celular (issue #391): saudação no Início, nome da tela nas outras
  const tituloTopo =
    tab === "dashboard"
      ? `${saudacaoDoMomento()}, ${primeiroNome(profile)}`
      : (NAV.find((n) => n.id === navAtiva)?.label ?? "AriTur");

  // Papel não enxerga a aba atual (ex.: motorista cai no app com "atendimento"
  // selecionado) → manda para a primeira aba que ele pode ver.
  useEffect(() => {
    if (role && NAV.length > 0 && !tabPermitida) setTab(NAV[0].id);
  }, [role, NAV, tabPermitida]);

  // Atalho de teclado (desktop): "/" ou Ctrl/⌘+K abre a busca global.
  useEffect(() => {
    const onKey = (e) => {
      const alvo = e.target;
      const digitando =
        alvo &&
        (alvo.tagName === "INPUT" ||
          alvo.tagName === "TEXTAREA" ||
          alvo.tagName === "SELECT" ||
          alvo.isContentEditable);
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setBuscaAberta(true);
      } else if (e.key === "/" && !digitando && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setBuscaAberta(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const irParaBusca = ({ tab: destino, deepLink: dl }) => {
    setTab(destino);
    setDeepLink(dl ? { ...dl, at: Date.now() } : null);
    setBuscaAberta(false);
  };
  // Troca de aba pela navegação normal: descarta qualquer deep-link pendente.
  const mudarAba = (id) => {
    // o assistente é uma folha por cima de qualquer tela (issue #516), não uma tela
    if (id === "assistente") {
      abrirAssistente();
      return;
    }
    setTab(id);
    setDeepLink(null);
  };
  const atualizarApp = useCallback(() => {
    try {
      sessionStorage.setItem(CHAVE_ABA, tab);
    } catch {
      /* sem armazenamento: volta na Agenda */
    }
    window.location.reload();
  }, [tab]);
  const irParaHoje = () => setDeepLink({ kind: "data", data: todayStr(), at: Date.now() });
  useEffect(() => {
    if (!agendou) return undefined;
    const t = setTimeout(() => setAgendou(""), 5000);
    return () => clearTimeout(t);
  }, [agendou]);
  const podeAgendar = ["admin", "atendente"].includes(role);
  const tabComData = tab === "agenda" || tab === "lista";

  const ready = useLazyTab(tab);
  // primeiraCargaRef trava em `false` assim que R e cfg terminam de
  // carregar pela primeira vez. Sem isso, `loading` reagia a QUALQUER
  // refetch de R (ex.: o que roda depois de criar uma reserva) sempre que
  // a janela de reservas ainda estivesse vazia — trocando a árvore
  // Suspense/aba pela <TabSkeleton>, o que desmonta a aba ativa e perde
  // seu estado local (ex.: um formulário aberto de um modal da Agenda ou o wizard antigo
  // de Reservar voltava pro passo 0 ao criar uma reserva).
  const primeiraCargaRef = useRef(true);
  useEffect(() => {
    if (!R.loading && !cfg.loading) primeiraCargaRef.current = false;
  });
  const loading =
    primeiraCargaRef.current &&
    ((R.loading && reservas.length === 0) || (cfg.loading && cfg.trips.ida.pontos.length === 0));
  const pendentesCount = reservas.filter(
    (r) => r.status === "pendente" || r.status === "espera",
  ).length;
  const notif = useNotifications({ enabled: !!role });
  const pend = usePendencias({ enabled: podeAgendar });
  const pendenciasCount = pend.total;

  return (
    <NotificacoesContext.Provider value={notif}>
      <CategoriasContext.Provider value={categorias}>
        <BairrosContext.Provider value={bairros}>
          <DropoffContext.Provider value={dropoff}>
            <PedidoProvider pode={podeAgendar} trips={trips}>
              <div
                className="min-h-screen w-full flex relative"
                style={{
                  background: noInicio ? INICIO.fundo : C.bg,
                  fontFamily: FONTE,
                  color: C.ink,
                  transition: "background-color .3s ease",
                }}
              >
                <GlobalStyles />
                {/* brilho do fundo só no Início (#391); o resto é asfalto liso (crítica, #393) */}
                {noInicio && <VideoBackdrop variant="app" />}
                {/* arrastar para baixo no topo atualiza, sem fechar e abrir o app (issue #353) */}
                <PuxarParaAtualizar onAtualizar={atualizarApp} cor={C.amber} fundo={C.panel} />
                {/* no Assistente o "+" cobriria o campo do pedido (issue #288) */}
                {noInicio && (
                  <QuickActionsFab
                    noInicio={noInicio}
                    onBuscar={() => setBuscaAberta(true)}
                    onAgendar={() => setAgendarAberto(true)}
                    onHoje={irParaHoje}
                    mostrarHoje={tabComData}
                    podeAgendar={podeAgendar}
                    onAssistente={
                      NAV.some((n) => n.id === "assistente") ? () => mudarAba("assistente") : null
                    }
                    onPendencias={
                      TELAS.includes("pendencias") && tab !== "pendencias"
                        ? () => mudarAba("pendencias")
                        : null
                    }
                    pendencias={pendenciasCount}
                  />
                )}
                {!noInicio && (tab === "agenda" || tab === "lista") && podeAgendar && (
                  <FabPrincipal
                    rotulo="Reserva"
                    aria="Nova reserva"
                    soCelular
                    onClick={() => setAgendarAberto(true)}
                  />
                )}
                {TELAS.includes("assistente") && (
                  <Assistente
                    nome={profile?.name}
                    pendencias={pend}
                    noInicio={noInicio}
                    onIrPendencias={
                      TELAS.includes("pendencias") ? () => mudarAba("pendencias") : null
                    }
                  />
                )}
                {tab === "financeiro" && (
                  <FabPrincipal
                    rotulo="Lançar"
                    aria="Novo lançamento"
                    onClick={() => setPedidoLancar({ at: Date.now() })}
                  />
                )}
                {buscaAberta && (
                  <GlobalSearchOverlay
                    onClose={() => setBuscaAberta(false)}
                    onNavigate={irParaBusca}
                    navIds={TELAS}
                  />
                )}
                {agendarAberto && (
                  <Suspense fallback={null}>
                    <NovaReservaModal
                      dataInicial={deepLink?.kind === "data" ? deepLink.data : todayStr()}
                      trips={trips}
                      capacidade={capacidadeAtiva}
                      capacidadeDe={capacidadeDe}
                      onCriar={R.createReservation}
                      inicial={agendarInicial}
                      onEncomenda={() => {
                        setAgendarAberto(false);
                        setAgendarInicial(null);
                        if (tab !== "agenda") setTab("agenda");
                        setPedidoEncomenda({ at: Date.now() });
                      }}
                      onClose={(r) => {
                        setAgendarAberto(false);
                        setAgendarInicial(null);
                        if (r?.ok) {
                          setTab("lista");
                          setDeepLink({ kind: "data", data: r.data, at: Date.now() });
                          setAgendou(
                            (r.status === "pendente"
                              ? `${r.nome} agendado(a) como pendente.`
                              : r.status === "espera"
                                ? `${r.nome} entrou na lista de espera.`
                                : `${r.nome} agendado(a) e confirmado(a).`) +
                              (r.aviso ? ` ${r.aviso}` : ""),
                          );
                        }
                      }}
                    />
                  </Suspense>
                )}
                {agendou && (
                  <div
                    className="anim-slideDown fixed left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 text-xs rounded-lg px-4 py-2.5 max-w-[92vw]"
                    style={{
                      top: "max(0.75rem, env(safe-area-inset-top))",
                      background: C.panel2,
                      color: C.ink,
                      border: `1px solid ${C.border}`,
                      boxShadow: "0 4px 16px rgba(0,0,0,.4)",
                    }}
                  >
                    <CheckCircle2 size={15} />
                    <span className="font-medium">{agendou}</span>
                    <button type="button" onClick={() => setAgendou("")} className="ml-1">
                      <X size={13} />
                    </button>
                  </div>
                )}
                <div
                  className="hidden md:flex flex-col w-64 shrink-0 border-r relative overflow-hidden z-10"
                  style={{ borderColor: C.border, background: C.panel }}
                >
                  <div
                    className="px-5 pt-6 pb-5 border-b relative"
                    style={{
                      borderColor: C.border,
                      background:
                        "radial-gradient(120% 120% at 85% 0%, rgba(116,13,22,.45) 0%, rgba(0,0,0,0) 70%)",
                    }}
                  >
                    <AriturLogo />
                    <div
                      className="text-[11px] mt-3 flex items-center justify-center gap-1.5"
                      style={{ color: C.inkFaint }}
                    >
                      <Wifi
                        size={11}
                        className={R.loading ? "pulse-dot" : ""}
                        style={{ color: R.error ? C.red : C.green }}
                      />
                      {R.error ? "Sem conexão…" : "Sincronizado"} ·{" "}
                      {{ ia: "IA atendendo", sombra: "Bot aprendendo" }[modoAtendimento] ||
                        "Atend. manual"}
                    </div>
                  </div>
                  <nav className="flex-1 py-3 px-3 overflow-y-auto relative z-10">
                    {NAV_GRUPOS.map((grupo) => {
                      const itens = NAV.filter((n) => n.grupo === grupo);
                      if (itens.length === 0) return null;
                      return (
                        <div key={grupo} className="mb-1.5">
                          {grupo !== "Principal" && (
                            <div
                              className="px-3 pt-3 pb-1 text-[10px] font-semibold tracking-[0.18em]"
                              style={{ color: C.inkFaint }}
                            >
                              {grupo.toUpperCase()}
                            </div>
                          )}
                          {itens.map((n) => {
                            const Icon = n.icon;
                            const active = navAtiva === n.id;
                            return (
                              <button
                                key={n.id}
                                onClick={() => mudarAba(n.id)}
                                className="nav-item tab-btn btn-press w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm relative my-0.5"
                                style={{
                                  background: active ? C.brand : "transparent",
                                  color: active ? C.onBrand : C.inkSoft,
                                  fontWeight: active ? 600 : 500,
                                  boxShadow: active ? `0 8px 20px -8px ${C.brandGlow}` : "none",
                                }}
                              >
                                {active && (
                                  <span
                                    className="absolute left-0 top-1/2 -translate-y-1/2 rounded-r-full"
                                    style={{ width: 3, height: 18, background: "#fff" }}
                                  />
                                )}
                                <Icon size={16} />
                                {n.label}
                                {((n.id === "agenda" && pendentesCount > 0) ||
                                  (n.id === "atendimento" && pendenciasCount > 0)) && (
                                  <span
                                    className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full font-semibold"
                                    style={{
                                      background: active ? "rgba(255,255,255,.22)" : C.panel2,
                                      color: active ? C.onBrand : C.ink,
                                    }}
                                  >
                                    {n.id === "agenda" ? pendentesCount : pendenciasCount}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                  </nav>
                  <div className="px-4 py-3 border-t relative" style={{ borderColor: C.border }}>
                    <div
                      className="flex items-center gap-2.5 rounded-xl px-2.5 py-2"
                      style={{ background: C.panel2 }}
                    >
                      <span
                        className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                        style={{
                          background: C.brand,
                          color: "#fff",
                        }}
                      >
                        {(usuario || "?").slice(0, 2).toUpperCase()}
                      </span>
                      <span className="min-w-0 leading-tight flex-1">
                        <span
                          className="block text-xs font-semibold truncate"
                          style={{ color: C.ink }}
                        >
                          {usuario}
                        </span>
                        <span
                          className="block text-[10px] capitalize"
                          style={{ color: C.inkFaint }}
                        >
                          {profile?.role || "—"}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={signOut}
                        className="btn-press rounded-lg p-1.5 shrink-0"
                        style={{ color: C.inkFaint }}
                        title="Sair da conta"
                        aria-label="Sair da conta"
                      >
                        <LogOut size={15} />
                      </button>
                    </div>
                  </div>
                </div>

                <MobileNav
                  nav={NAV}
                  tab={navAtiva}
                  onSelect={mudarAba}
                  pendentesCount={pendentesCount}
                  pendenciasCount={pendenciasCount}
                  maisAberto={maisAberto}
                  setMaisAberto={setMaisAberto}
                  onSair={signOut}
                  perfil={profile}
                  docada={!noInicio}
                />

                {/* sem z-index aqui: as janelas das telas (z-40) precisam ficar por cima da barra de baixo
                  e do botão "+" (issue #393) */}
                <div className="flex-1 min-w-0 pb-44 md:pb-0 overflow-x-clip relative">
                  {/* topo do celular (issue #391): o AT, o nome da tela e o dia, o sino e sair */}
                  <header
                    ref={topoRef}
                    data-testid="topo-tela"
                    className={`md:hidden sticky top-0 z-20 flex items-center gap-3 pl-3 pr-3 ${
                      noInicio ? "topo-at pb-[18px]" : "topo-liso pb-2"
                    }`}
                    style={{ paddingTop: "max(0.55rem, env(safe-area-inset-top))" }}
                  >
                    <AriturMark size={noInicio ? 46 : 34} />
                    {/* a Agenda põe aqui a data com setas (crítica de design, issue #393) */}
                    {tab === "agenda" && <div id="topo-slot" className="flex-1 min-w-0" />}
                    <div className={tab === "agenda" ? "sr-only" : "flex-1 min-w-0"}>
                      <h1
                        className="truncate"
                        style={{
                          fontSize: noInicio ? 19 : 17,
                          fontWeight: 700,
                          letterSpacing: noInicio ? "-0.025em" : "-0.01em",
                          lineHeight: 1.2,
                          color: C.ink,
                        }}
                      >
                        {tituloTopo}
                      </h1>
                      {noInicio && (
                        <p className="truncate text-xs" style={{ color: C.inkSoft }}>
                          {diaPorExtenso()}
                        </p>
                      )}
                    </div>
                    {!noInicio && tab !== "agenda" && (
                      <button
                        type="button"
                        onClick={() => setBuscaAberta(true)}
                        aria-label="Buscar"
                        className="btn-press w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                        style={{ color: C.inkSoft }}
                      >
                        <Search size={19} />
                      </button>
                    )}
                    <SinoNotificacoes />
                    <button
                      type="button"
                      onClick={() => setMaisAberto((v) => !v)}
                      aria-expanded={maisAberto}
                      className="btn-press w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                      style={{
                        color: maisAberto ? C.ink : C.inkSoft,
                        background: maisAberto ? C.panel2 : "transparent",
                      }}
                      aria-label="Mais"
                    >
                      <MoreHorizontal size={20} />
                    </button>
                  </header>
                  <AvisoSemInternet
                    desde={R.offlineDesde}
                    cor={C.amber}
                    fundo={C.amberSoft}
                    texto={C.inkSoft}
                  />
                  <AvisoListaCortada cor={C.red} fundo={C.redSoft} texto={C.inkSoft} />
                  {profile?.somente_leitura && (
                    <div
                      role="status"
                      data-testid="login-de-demonstracao"
                      className="mb-3 text-sm rounded-xl px-3 py-2"
                      style={{ background: C.amberSoft, color: C.ink }}
                    >
                      Login de demonstração: você vê tudo, mas nada é gravado.
                    </div>
                  )}
                  {podeAgendar && !profile?.somente_leitura && <ConfirmarVeiculoDoDia />}
                  {podeAgendar && (
                    <AvisoAgendadoSemReserva
                      pendencias={pend.pendencias}
                      onResolver={
                        TELAS.includes("pendencias") && tab !== "pendencias"
                          ? () => mudarAba("pendencias")
                          : null
                      }
                      onAbrir={
                        TELAS.includes("pendencias")
                          ? (id) => {
                              setTab("pendencias");
                              setDeepLink({ kind: "pendencia", id, at: Date.now() });
                            }
                          : null
                      }
                    />
                  )}
                  {R.error && !loading && (
                    <div
                      className="anim-slideDown mx-4 md:mx-10 mt-4 rounded-lg border px-3 py-2.5 flex items-center justify-between gap-3"
                      style={{ borderColor: C.red, background: C.redSoft }}
                    >
                      <div className="flex items-center gap-2 text-xs" style={{ color: C.red }}>
                        <AlertTriangle size={14} className="shrink-0" />
                        <span>Não foi possível carregar as reservas do servidor.</span>
                      </div>
                      <button
                        onClick={R.refetch}
                        className="btn-press text-xs px-2 py-1 rounded-md"
                        style={{ background: C.red, color: C.onBrand }}
                      >
                        Tentar de novo
                      </button>
                    </div>
                  )}
                  {grupoAtual && (
                    <SubAbas
                      telas={grupoAtual.telas.filter((t) => TELAS.includes(t.id))}
                      ativa={tab}
                      onChange={mudarAba}
                      badges={{ pendencias: pendenciasCount, ...contagensAtendimento }}
                    />
                  )}
                  {loading || !ready || !tabPermitida ? (
                    <TabSkeleton tab={tab} />
                  ) : (
                    <Suspense fallback={<TabSkeleton tab={tab} />}>
                      {/* mesmo respiro entre o topo e o primeiro bloco em toda tela (issue #399) */}
                      <div className={`anim-fadeIn ${tab === "dashboard" ? "" : "pt-4 md:pt-0"}`}>
                        {["atendimento", "para_lancar", "bot"].includes(tab) && (
                          <AtendimentoTab
                            onContagens={setContagensAtendimento}
                            vista={{ para_lancar: "lancar", bot: "bot" }[tab] ?? "conversas"}
                            modoAtendimento={modoAtendimento}
                            onNavigate={irParaBusca}
                            trips={trips}
                            onAgendar={
                              podeAgendar
                                ? (inicial) => {
                                    setAgendarInicial(inicial);
                                    setAgendarAberto(true);
                                  }
                                : null
                            }
                          />
                        )}
                        {tab === "agenda" && (
                          <AgendaTab
                            reservas={reservas}
                            R={R}
                            capacidade={capacidadeAtiva}
                            capacidadeDe={capacidadeDe}
                            trips={trips}
                            segundaAtiva={cfg.segundaAtiva}
                            segundaHoras={cfg.segundaHoras}
                            deepLink={deepLink}
                            onAgendar={podeAgendar ? () => setAgendarAberto(true) : null}
                            pedidoEncomenda={pedidoEncomenda}
                            podeVerPassageiro={TAB_ROLES.passageiros.includes(role)}
                            onAgendarPassageiro={
                              podeAgendar
                                ? (inicial) => {
                                    setAgendarInicial(inicial);
                                    setAgendarAberto(true);
                                  }
                                : null
                            }
                            podeAvisar={podeAgendar}
                          />
                        )}
                        {tab === "lista" && (
                          <ListaTab
                            reservas={reservas}
                            R={R}
                            trips={trips}
                            deepLink={deepLink}
                            onAgendar={podeAgendar ? () => setAgendarAberto(true) : null}
                          />
                        )}
                        {tab === "pendencias" && (
                          <PendenciasTab
                            pend={pend}
                            deepLink={deepLink}
                            onAssistente={
                              TELAS.includes("assistente")
                                ? (p) => abrirAssistente(pedidoDaPendencia(p))
                                : null
                            }
                          />
                        )}
                        {tab === "passageiros" && (
                          <PassageirosTab
                            trips={trips}
                            deepLink={deepLink}
                            onAgendar={
                              podeAgendar
                                ? (inicial) => {
                                    setAgendarInicial(inicial);
                                    setAgendarAberto(true);
                                  }
                                : null
                            }
                          />
                        )}
                        {tab === "financeiro" && (
                          <FinanceiroTab
                            pix={cfgSettings.pix}
                            deepLink={deepLink}
                            pedidoLancar={pedidoLancar}
                          />
                        )}
                        {tab === "gestao" && <GestaoTab deepLink={deepLink} />}
                        {tab === "operacao" && <OperacaoTab />}
                        {tab === "vencimentos" && <VencimentosTab />}
                        {tab === "extrato" && <ExtratoTab />}
                        {tab === "fechamento" && <FechamentoTab />}
                        {tab === "dashboard" && (
                          <DashboardTab
                            reservas={reservas}
                            capacidade={capacidadeAtiva}
                            capacidadeDe={capacidadeDe}
                            trips={trips}
                            pendencias={pendenciasCount}
                            onIr={irParaBusca}
                          />
                        )}
                        {tab === "sistema" && (
                          <SistemaTab
                            reservas={reservas}
                            capacidade={capacidadeAtiva}
                            cfg={cfg}
                            modoAtendimento={modoAtendimento}
                            onSetModo={cfgSettings.setAttendanceMode}
                            onNavigate={irParaBusca}
                            deepLink={deepLink}
                          />
                        )}
                      </div>
                    </Suspense>
                  )}
                </div>
              </div>
            </PedidoProvider>
          </DropoffContext.Provider>
        </BairrosContext.Provider>
      </CategoriasContext.Provider>
    </NotificacoesContext.Provider>
  );
}
export default function App() {
  return (
    <ErrorBoundary>
      <AssistenteProvider>
        <AppInner />
      </AssistenteProvider>
    </ErrorBoundary>
  );
}
