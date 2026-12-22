import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Plus, Search, ChevronLeft, ChevronRight, CheckCircle2, Truck, MessageCircle, Copy, Pencil } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth, useFiltroUnidade } from '../lib/AuthContext'
import type { Caminhoneiro, StatusLead } from '../lib/database.types'
import { STATUS_LEAD_CLASSES, STATUS_LEAD_LABEL } from '../lib/status'
import Badge from '../components/Badge'
import NovoLeadModal from '../components/NovoLeadModal'
import RegistrarAfericaoModal from '../components/RegistrarAfericaoModal'

// A fila devolve, junto do lead, a frota a que ele pertence — para o selo
// "Frota" aparecer sem precisar de uma consulta por linha.
type LeadNaFila = Caminhoneiro & {
  empresa_nome?: string | null
  empresa_situacao?: 'contrato' | 'prospecto' | null
}

type FiltroLead = StatusLead | 'todos' | 'sem_tacografo' | 'sem_telefone' | 'fora_de_area' | 'dono_trocou' | 'nao_roda_mais'

const FILTROS: Array<{ label: string; value: FiltroLead }> = [
  { label: 'Todos', value: 'todos' },
  { label: 'Novo', value: 'novo' },
  { label: 'Mensagem enviada', value: 'mensagem_enviada' },
  { label: 'Contatado', value: 'contatado' },
  { label: 'Sem resposta', value: 'sem_resposta' },
  { label: 'Agendado', value: 'agendado' },
  { label: 'Aferido', value: 'aferido' },
  { label: 'Recusado', value: 'recusado' },
  { label: 'Sem tacógrafo', value: 'sem_tacografo' },
  { label: 'Trocou de dono', value: 'dono_trocou' },
  // 0119 — bateu / saiu de operação. Fora de tudo que é "a trabalhar"; fica aqui
  // para a gestão ver quantos são e desfazer se preciso.
  { label: 'Não roda mais', value: 'nao_roda_mais' },
  // 0091 — o avesso da fila: quem não tem número para discar. Fica fora do dia a
  // dia da operadora (era isso que fazia 17 de 84 ligações darem em nada) e visível
  // para quem pode resolver: recaptura do RNTRC ou telefone da frota.
  { label: 'Sem telefone', value: 'sem_telefone' },
  // 0095 — o dono afere este caminhão em outra praça. Não é alvo, mas fica visível
  // para a gestão poder desfazer e para medir quanto da base é de fora.
  { label: 'Fora de área', value: 'fora_de_area' },
]

const PAGE_SIZE = 100

// Um quadradinho por página. Com 100 por página a operadora tem ~6 a 10 páginas,
// e todas cabem na tela — é o caso normal. Acima de 12 (só acontece no admin
// olhando a base inteira) volta a resumir com '…', senão viraria uma fileira de
// 100 quadradinhos.
const MAX_QUADRADINHOS = 12

function paginasVisiveis(atual: number, total: number): (number | '…')[] {
  if (total <= MAX_QUADRADINHOS) return Array.from({ length: total }, (_, i) => i + 1)

  const paginas = new Set<number>([1, total, atual, atual - 1, atual + 1])
  // perto das pontas, estica para o outro lado para manter sempre 7 posições
  if (atual <= 3) [2, 3, 4].forEach((p) => paginas.add(p))
  if (atual >= total - 2) [total - 3, total - 2, total - 1].forEach((p) => paginas.add(p))

  const ordenadas = [...paginas].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b)

  const saida: (number | '…')[] = []
  ordenadas.forEach((p, i) => {
    if (i > 0 && p - ordenadas[i - 1] > 1) saida.push('…')
    saida.push(p)
  })
  return saida
}
const VALIDADE_ANOS = 2

// Vencimento = última aferição + 2 anos. Retorna { texto, classe } ou null (sem data).
function vencimento(iso: string | null): { texto: string; classe: string } | null {
  if (!iso) return null
  const base = new Date(iso.slice(0, 10) + 'T00:00:00')
  if (isNaN(base.getTime())) return null
  const venc = new Date(base)
  venc.setFullYear(venc.getFullYear() + VALIDADE_ANOS)
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  const dias = Math.round((venc.getTime() - hoje.getTime()) / 86400000)
  const texto = `${String(venc.getDate()).padStart(2, '0')}/${String(venc.getMonth() + 1).padStart(2, '0')}/${venc.getFullYear()}`
  let classe = 'text-ink-6'
  if (dias < 0) classe = 'text-rose-400 font-bold'
  else if (dias <= 60) classe = 'text-amber-400 font-bold'
  return { texto, classe }
}

// 28/10 — por que este caminhão não está na fila? O cartão "fora da fila" dizia
// sempre "o vencimento ainda está longe" — e o DPE4I54 estava VENCIDO há 13 meses.
// A frase agora é calculada do próprio lead, na mesma ordem da régua do banco:
// sem data (sem tacógrafo) · vencido há mais que o piso · ainda longe da janela ·
// não roda mais · fora de área · trocou de dono · sem telefone / telefone inválido · recusou.
// Janela e piso são os da régua (45 dias / 12 meses) — iguais nas duas unidades.
const JANELA_DIAS = 45
const PISO_DIAS = 365
function motivoForaDaFila(l: Caminhoneiro): string {
  if (!l.data_ultima_afericao || !l.tem_tacografo) return 'Não aparece na lista porque não tem data de aferição — sem tacógrafo, até prova em contrário.'
  const base = new Date(l.data_ultima_afericao.slice(0, 10) + 'T00:00:00')
  const venc = new Date(base)
  venc.setFullYear(venc.getFullYear() + VALIDADE_ANOS)
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  const dias = Math.round((venc.getTime() - hoje.getTime()) / 86400000)
  if (dias < -PISO_DIAS) return `Não aparece na lista porque venceu há ${Math.round(-dias / 30)} meses — mais que os 12 meses da régua: provavelmente vendido ou aferindo em outra praça.`
  if (dias > JANELA_DIAS) return `Não aparece na lista porque o vencimento ainda está longe (faltam ${dias} dias; a fila mostra 45).`
  if (l.nao_roda_em) return 'Não aparece na lista porque foi marcado como "não roda mais" (bateu / saiu de operação).'
  if (l.fora_de_area_em) return 'Não aparece na lista porque foi marcado como "roda em outra praça".'
  if (l.dono_trocou_em) return 'Não aparece na lista porque o dono informou que não é mais dele — aguarda a troca de proprietário.'
  if (l.telefone_invalido_em || !l.telefone || l.telefone.replace(/\D/g, '').length < 10) return 'Não aparece na lista porque está sem telefone válido.'
  if (l.status === 'recusado') return 'Não aparece na lista porque recusou na última conversa.'
  return 'Está dentro do vencimento, mas fora da fila da operadora.'
}

// Guarda qual lead a operadora abriu por último. Ao voltar da ficha, a lista
// rola até ele e o destaca — assim ela retoma a sequência de onde parou em vez
// de cair no topo da página 1. Fica em sessionStorage (morre ao fechar a aba).
const LS_ULTIMO_LEAD = 'lacre.ultimoLead'

// A lista mostra só a janela (45 dias). Em São Bernardo isso deixa 1.500 leads da
// carteira fora do alcance da operadora — e quando um desses caminhões aparece na
// porta para aferir, ela busca a placa, não acha, e o "Novo lead" criaria uma
// duplicata: a linha antiga guardaria a data velha e voltaria para a fila depois.
// Por isso, quando a busca não devolve nada E o que foi digitado é uma placa
// inteira, o app faz uma segunda consulta que alcança a unidade toda — uma placa
// por vez, no máximo um resultado, registrada no log. É preciso já saber a placa;
// não dá para varrer base com isso.
function normalizaPlaca(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '')
}
const PLACA_COMPLETA = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/

// Quem aferiu num posto do grupo é cliente da casa; quem aferiu em outro lugar é
// cliente de concorrente — e para esse o caminho é LIGAR, não mandar mensagem.
// Foi a mistura dos dois que restringiu o número da Tacorrei em 28/08. A conta é
// do banco (`nosso`, posto_do_grupo): o front não sabe o nome de posto nenhum.
function ehCliente(lead: { nosso?: boolean }): boolean {
  return lead.nosso ?? false
}

const MESES_PT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

// '2026-10' → 'out/26'
function rotuloMes(mes: string): string {
  const [a, m] = mes.split('-')
  return `${MESES_PT[Number(m) - 1] ?? m}/${a.slice(2)}`
}

export default function Leads() {
  const { membro } = useAuth()
  const filtroUnidade = useFiltroUnidade()
  const isAdmin = membro?.papel === 'admin'
  // "Sem telefone" é trabalho de gestão, não de operadora: ninguém liga para quem
  // não tem número. Quem resolve é quem pede recaptura ou acha o telefone da frota.
  const isGestao = isAdmin || membro?.papel === 'admin_unidade'
  // A fila "Sem tacógrafo" é só para o admin; a funcionária não vê esse público.
  const filtros = FILTROS.filter(
    (f) =>
      (f.value !== 'sem_tacografo' || isAdmin) &&
      (f.value !== 'sem_telefone' || isGestao) &&
      (f.value !== 'fora_de_area' || isGestao) &&
      (f.value !== 'dono_trocou' || isGestao) &&
      (f.value !== 'nao_roda_mais' || isGestao),
  )
  const [leads, setLeads] = useState<LeadNaFila[]>([])
  const [loading, setLoading] = useState(true)
  // Filtro, busca e página moram na URL: voltar da ficha (ou dar refresh, ou usar
  // o botão do navegador) devolve a lista exatamente como estava.
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  // Placa copiada há pouco (mostra "copiada" por 1,5 s no lugar do ícone).
  const [placaCopiada, setPlacaCopiada] = useState<string | null>(null)
  function copiarPlaca(id: string, placa: string) {
    navigator.clipboard?.writeText(placa).then(
      () => {
        setPlacaCopiada(id)
        window.setTimeout(() => setPlacaCopiada((atual) => (atual === id ? null : atual)), 1500)
      },
      () => undefined,
    )
  }
  const [filtro, setFiltro] = useState<FiltroLead>((params.get('f') as FiltroLead) || 'todos')
  // Mês de vencimento: a operadora trabalha um lote com sentido ("os que vencem em
  // outubro") em vez de "a página 7", que não quer dizer nada. Também dá para
  // dividir o mês entre as duas sem uma pisar na outra.
  const [mes, setMes] = useState<string | null>(params.get('m'))
  const [meses, setMeses] = useState<Array<{ mes: string; total: number; novos: number }>>([])
  const [busca, setBusca] = useState(params.get('q') ?? '')
  const [buscaDebounced, setBuscaDebounced] = useState(params.get('q') ?? '')
  const [page, setPage] = useState(Math.max(0, Number(params.get('p') ?? 1) - 1))
  const [total, setTotal] = useState(0)
  const [showNovo, setShowNovo] = useState(false)
  const [irPara, setIrPara] = useState('')
  // Achado da busca por placa exata (fora da janela) — ver comentário em normalizaPlaca.
  const [foraDaJanela, setForaDaJanela] = useState<
    (Caminhoneiro & { empresa_nome?: string | null; empresa_contato?: string | null }) | null
  >(null)
  const [placaAferir, setPlacaAferir] = useState<string | null>(null)
  const [placaAferida, setPlacaAferida] = useState(false)
  // Cota de WhatsApp do dia — a operadora precisa ver quanto sobrou ANTES de
  // começar a rodada, não descobrir no meio que a trava fechou.
  const [cota, setCota] = useState<{ limite: number; usadas: number; restantes: number } | null>(null)

  useEffect(() => {
    let cancelado = false
    supabase.rpc('cota_whatsapp_hoje', { p_unidade: filtroUnidade }).then(({ data, error }) => {
      if (cancelado || error || !data) return
      const c = data as { limite: number | null; usadas: number; restantes: number | null }
      if (c.limite == null || c.restantes == null) return
      setCota({ limite: c.limite, usadas: c.usadas, restantes: c.restantes })
    })
    return () => {
      cancelado = true
    }
  }, [filtroUnidade, leads])

  // debounce da busca
  useEffect(() => {
    const t = setTimeout(() => setBuscaDebounced(busca), 400)
    return () => clearTimeout(t)
  }, [busca])

  // ao mudar filtro/busca/unidade, volta pra primeira página
  const primeiraCarga = useRef(true)
  useEffect(() => {
    if (primeiraCarga.current) {
      // não zera a página na montagem, senão perderíamos a página vinda da URL
      primeiraCarga.current = false
      return
    }
    setPage(0)
  }, [filtro, buscaDebounced, filtroUnidade, mes])

  // espelha o estado da lista na URL
  useEffect(() => {
    const novo = new URLSearchParams()
    if (page > 0) novo.set('p', String(page + 1))
    if (filtro !== 'todos') novo.set('f', filtro)
    if (buscaDebounced) novo.set('q', buscaDebounced)
    if (mes) novo.set('m', mes)
    setParams(novo, { replace: true })
  }, [page, filtro, buscaDebounced, mes, setParams])

  // `aindaVale` permite descartar uma resposta que chegou atrasada, depois que o
  // filtro/unidade já mudou (senão a lista antiga sobrescreve a nova — ver Dashboard).
  const carregar = useCallback(async (aindaVale: () => boolean = () => true) => {
    setLoading(true)
    // A lista NÃO consulta a tabela direto. Vai pela RPC `listar_leads`, que impõe
    // teto de 100 por página e registra o acesso em `acessos_lead`. Era por aqui
    // que dava para puxar 1.000 registros de uma vez sem deixar rastro.
    const { data, error } = await supabase.rpc('listar_leads', {
      p_pagina: page + 1,
      p_tamanho: PAGE_SIZE,
      p_filtro: filtro,
      p_busca: buscaDebounced.trim() || null,
      p_unidade: filtroUnidade,
      p_mes: mes,
    })

    if (!aindaVale()) return
    if (error) {
      setLeads([])
      setTotal(0)
      setLoading(false)
      return
    }
    const res = data as { total: number; leads: LeadNaFila[] } | null
    setLeads(res?.leads ?? [])
    setTotal(Number(res?.total ?? 0))
    setLoading(false)
  }, [page, filtro, buscaDebounced, filtroUnidade, mes])

  // Meses disponíveis, com a contagem de cada um — a chip já diz onde está o trabalho.
  useEffect(() => {
    let cancelado = false
    supabase.rpc('meses_de_vencimento', { p_unidade: filtroUnidade }).then(({ data, error }) => {
      if (cancelado || error || !data) return
      setMeses(data as Array<{ mes: string; total: number; novos: number }>)
    })
    return () => {
      cancelado = true
    }
  }, [filtroUnidade])

  useEffect(() => {
    let cancelado = false
    carregar(() => !cancelado)
    return () => {
      cancelado = true
    }
  }, [carregar])

  // Depois que a lista pinta, rola até o lead aberto por último e o destaca.
  const [destacado, setDestacado] = useState<string | null>(null)
  useEffect(() => {
    if (loading || leads.length === 0) return
    let id: string | null = null
    try {
      id = sessionStorage.getItem(LS_ULTIMO_LEAD)
    } catch {
      return
    }
    if (!id || !leads.some((l) => l.id === id)) return
    try {
      sessionStorage.removeItem(LS_ULTIMO_LEAD)
    } catch {
      // ignora
    }
    setDestacado(id)
    // espera o navegador pintar a linha antes de rolar
    requestAnimationFrame(() => {
      document.getElementById(`lead-${id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
    const t = setTimeout(() => setDestacado(null), 2500)
    return () => clearTimeout(t)
  }, [loading, leads])

  // Segunda tentativa: a lista não achou nada e o que foi digitado é uma placa
  // completa. Só então vale a pena alcançar a base inteira da unidade.
  useEffect(() => {
    setForaDaJanela(null)
    setPlacaAferida(false)
    if (loading) return
    const placa = normalizaPlaca(buscaDebounced.trim())
    if (total > 0 || !PLACA_COMPLETA.test(placa)) return

    let cancelado = false
    supabase.rpc('buscar_por_placa', { p_placa: placa }).then(({ data, error }) => {
      if (cancelado || error || !data) return
      setForaDaJanela(data as Caminhoneiro & { empresa_nome?: string | null })
    })
    return () => {
      cancelado = true
    }
  }, [loading, total, buscaDebounced])

  // Reparte os meses: atrasados somam numa chip só; os três primeiros meses à
  // frente ficam à mão; o resto vai para a lista suspensa.
  // O número da chip é o TOTAL — o mesmo que a lista mostra ao clicar. "Sem contato"
  // fica na dica: mostrar só os "Novo" na chip fazia o botão dizer 67 com a lista em 300.
  const mesAtual = new Date().toISOString().slice(0, 7)
  const vencidos = meses.filter((m) => m.mes < mesAtual).reduce((s, m) => s + Number(m.total ?? 0), 0)
  const vencidosNovos = meses.filter((m) => m.mes < mesAtual).reduce((s, m) => s + Number(m.novos ?? 0), 0)
  const aFrente = meses.filter((m) => m.mes >= mesAtual)
  const proximos = aFrente.slice(0, 3)
  const outros = aFrente.slice(3)

  const inicio = total === 0 ? 0 : page * PAGE_SIZE + 1
  const fim = Math.min((page + 1) * PAGE_SIZE, total)
  const temAnterior = page > 0
  const temProxima = fim < total
  const totalPaginas = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const paginas = paginasVisiveis(page + 1, totalPaginas)

  // "Ir para a página": aceita Enter ou o botão. Fora do intervalo, corrige para
  // a página mais próxima em vez de recusar — digitar 50 numa lista de 19 vai
  // para a 19, que é o que a pessoa queria dizer.
  function irParaPagina() {
    const n = parseInt(irPara, 10)
    if (!Number.isFinite(n)) return
    setPage(Math.min(Math.max(n, 1), totalPaginas) - 1)
    setIrPara('')
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-extrabold text-ink">Leads & Ligações</h1>
          <p className="text-sm text-ink-4">Caminhoneiros a contatar para aferição do tacógrafo</p>
        </div>
        <button
          onClick={() => setShowNovo(true)}
          className="flex items-center gap-1.5 bg-brand text-white text-sm font-bold px-4 py-2.5 rounded-xl hover:bg-brand-d transition-colors"
        >
          <Plus size={16} /> Novo lead
        </button>
      </div>

      {/* Vencimento. A primeira versão desenhava uma chip por mês e virou uma
          parede de 170 botões desde 2011 — o admin enxerga a base inteira, sem o
          piso de 12 meses. Agora: os atrasados viram UMA chip agregada, ficam os
          três meses à frente (que é o que se trabalha), e o resto sai da frente
          numa lista. Uma linha só, sempre. */}
      {meses.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          <span className="text-xs font-bold uppercase tracking-wide text-ink-4 mr-1">Vence em</span>

          <button
            onClick={() => setMes(null)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
              mes === null ? 'bg-brand text-white border-brand' : 'bg-card text-ink-6 border-line hover:bg-white/5'
            }`}
          >
            Todos
          </button>

          {vencidos > 0 && (
            <button
              onClick={() => setMes(mes === 'vencidos' ? null : 'vencidos')}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                mes === 'vencidos'
                  ? 'bg-rose-500 text-white border-rose-500'
                  : 'bg-rose-500/10 text-rose-300 border-rose-500/30 hover:bg-rose-500/20'
              }`}
              title={`Certificado já vencido — ${vencidosNovos} ainda sem contato`}
            >
              Vencidos <span className="tabular-nums opacity-80">{vencidos}</span>
            </button>
          )}

          {proximos.map((m) => (
            <button
              key={m.mes}
              onClick={() => setMes(m.mes === mes ? null : m.mes)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                mes === m.mes ? 'bg-brand text-white border-brand' : 'bg-card text-ink-6 border-line hover:bg-white/5'
              }`}
              title={`${m.total} leads, ${m.novos} ainda sem contato`}
            >
              {rotuloMes(m.mes)}
              <span className={`ml-1.5 tabular-nums ${mes === m.mes ? 'text-white/80' : 'text-ink-4'}`}>
                {m.total}
              </span>
            </button>
          ))}

          {outros.length > 0 && (
            <select
              value={outros.some((m) => m.mes === mes) ? (mes as string) : ''}
              onChange={(e) => setMes(e.target.value || null)}
              className="px-2.5 py-1.5 rounded-full text-xs font-bold border border-line bg-card text-ink-6 focus-ring outline-none"
            >
              <option value="">Outro mês…</option>
              {outros.map((m) => (
                <option key={m.mes} value={m.mes}>
                  {rotuloMes(m.mes)} — {m.total} ({m.novos} sem contato)
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar nome, telefone, cidade, placa…"
            className="pl-8 pr-3 py-2 border border-line rounded-xl text-sm w-72 focus-ring outline-none bg-card"
          />
        </div>
        {cota && (
          <div
            className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold ${
              cota.restantes === 0
                ? 'border-rose-500/40 text-rose-400 bg-rose-500/10'
                : cota.restantes <= 10
                  ? 'border-amber-500/40 text-amber-400 bg-amber-500/10'
                  : 'border-line text-ink-6'
            }`}
            title="Limite diário de mensagens da unidade. Protege o número de WhatsApp contra bloqueio."
          >
            <MessageCircle size={14} />
            {cota.restantes === 0
              ? `Cota de hoje encerrada (${cota.limite})`
              : `${cota.restantes} de ${cota.limite} mensagens hoje`}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {filtros.map((f) => (
            <button
              key={f.value}
              onClick={() => setFiltro(f.value)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                filtro === f.value
                  ? 'bg-brand text-white border-brand'
                  : 'bg-card text-ink-6 border-line hover:bg-white/5'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* 0091 — explica o que é esta lista, senão ela parece uma fila de trabalho
          e alguém vai tentar ligar para ela. */}
      {filtro === 'fora_de_area' && (
        <div className="card p-5 mb-4 border-amber-500/40">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
            Fora do nosso alvo
          </p>
          <p className="text-sm text-ink-6">
            Caminhões que o dono afere em outra praça — ele pode ter veículo aqui e
            veículo lá, e cada um afere onde roda. A operadora marcou isso na ligação e
            eles saíram da fila. Se algum foi marcado por engano, abra a ficha e clique
            em “voltar para a fila”.
          </p>
        </div>
      )}

      {filtro === 'nao_roda_mais' && (
        <div className="card p-5 mb-4 border-zinc-500/40">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
            Caminhões que saíram de operação
          </p>
          <p className="text-sm text-ink-6">
            A pessoa atendeu e disse que o caminhão bateu, foi desmontado ou parou de
            rodar. Não é alvo de ninguém: sai da fila, dos meses de vencimento e do
            envio de mensagem. A busca por placa continua achando, e a ficha tem o
            botão <b>voltar para a fila</b>. Se um dia aparecer uma aferição nova dele
            (no balcão ou numa importação), a marca cai sozinha.
          </p>
        </div>
      )}

      {filtro === 'dono_trocou' && (
        <div className="card p-5 mb-4 border-sky-500/40">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
            Esperando o cadastro alcançar a realidade
          </p>
          <p className="text-sm text-ink-6">
            A pessoa atendeu e disse que vendeu o caminhão — mas o cadastro do RNTRC
            ainda mostra ela como dona. O caminhão continua sendo alvo; quem está
            errado é o contato. Ele sai da fila e do envio de mensagem, mas a busca
            por placa continua achando, e ele <b>volta sozinho</b> quando uma
            importação trouxer outro CPF/CNPJ para aquela placa. Se souber quem
            comprou, abra a ficha e troque o dono no lápis — aí ele volta na hora.
          </p>
        </div>
      )}

      {filtro === 'sem_telefone' && (
        <div className="card p-5 mb-4 border-amber-500/40">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
            Fora da fila do dia
          </p>
          <p className="text-sm text-ink-6">
            Estes caminhões estão na carteira, mas não há número para discar: o
            telefone está em branco, é curto demais, ou já foi marcado como
            inválido. Eles não aparecem para a operadora — não há o que ela faça.
            Aqui é onde se decide o que fazer com eles: pedir recaptura no RNTRC,
            achar o telefone pela frota, ou deixar quietos.
          </p>
        </div>
      )}

      {/* Caminhão que está na base da unidade mas fora da janela — normalmente o
          walk-in que apareceu para aferir antes da hora. Some do caminho assim que
          a busca muda. Registrar por aqui evita a duplicata do "Novo lead". */}
      {foraDaJanela && (
        <div className="card p-5 mb-4 border-brand/40">
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-brand/15 text-brand flex items-center justify-center shrink-0">
              <Truck size={16} strokeWidth={2.3} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
                {foraDaJanela.empresa_nome ? 'Veículo de contrato' : 'Fora da fila, mas está na sua base'}
              </p>
              <p className="text-sm font-bold text-ink">
                {foraDaJanela.empresa_nome ?? foraDaJanela.nome}
              </p>
              <p className="text-sm text-ink-6">
                {foraDaJanela.placa_veiculo}
                {foraDaJanela.cidade ? ` · ${foraDaJanela.cidade}` : ''}
                {(() => {
                  const v = vencimento(foraDaJanela.data_ultima_afericao)
                  return v ? ` · vence ${v.texto}` : ''
                })()}
              </p>
              <p className="text-xs text-ink-4 mt-1">
                {foraDaJanela.empresa_nome
                  ? 'Este caminhão pertence a uma empresa com contrato — o motorista pode ser qualquer um. Registre a aferição por aqui que o vencimento dela já se atualiza sozinho na próxima relação mensal.'
                  : `${motivoForaDaFila(foraDaJanela)} Se ele veio aferir agora, registre por aqui — não crie um lead novo, senão a placa fica duplicada. Para corrigir o cadastro (telefone, chassi, dono), abra a ficha.`}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {/* 0120 — achar pela placa completa concede um passe de algumas horas: a
                  ficha abre mesmo fora da régua, e dá para corrigir o cadastro ali. */}
              <button
                onClick={() => {
                  try {
                    sessionStorage.setItem(LS_ULTIMO_LEAD, foraDaJanela.id)
                  } catch {
                    // ignora
                  }
                  navigate(`/leads/${foraDaJanela.id}`)
                }}
                className="flex items-center gap-1.5 border border-line bg-card text-ink-6 text-sm font-bold px-3.5 py-2 rounded-xl hover:bg-white/5 transition-colors"
                title="Abrir a ficha para corrigir o cadastro, registrar contato ou emitir a guia"
              >
                <Pencil size={15} /> Abrir ficha
              </button>
              {placaAferida ? (
                <span className="flex items-center gap-1.5 text-sm font-bold text-lucro">
                  <CheckCircle2 size={16} /> Registrado
                </span>
              ) : (
                <button
                  onClick={() => setPlacaAferir(foraDaJanela.id)}
                  className="flex items-center gap-1.5 bg-brand text-[#04120a] text-sm font-bold px-3.5 py-2 rounded-xl hover:bg-brand-d transition-colors"
                >
                  <CheckCircle2 size={16} /> Aferido
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-ink-4">Carregando…</p>
        ) : leads.length === 0 ? (
          <p className="p-6 text-sm text-ink-4">Nenhum lead encontrado.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-4 text-xs uppercase font-bold border-b border-line">
                <th className="px-5 py-3">Nome</th>
                {/* 09/11 — pedido da Fernanda: a placa na lista, para copiar e conferir
                    no sistema de OS se o caminhão já aferiu, sem abrir ficha por ficha. */}
                <th className="px-5 py-3">Placa</th>
                <th className="px-5 py-3">Telefone</th>
                <th className="px-5 py-3">Cidade/UF</th>
                <th className="px-5 py-3">Relação</th>
                <th className="px-5 py-3">Vencimento aferição</th>
                <th className="px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((lead) => {
                const venc = vencimento(lead.data_ultima_afericao)
                return (
                  <tr
                  key={lead.id}
                  id={`lead-${lead.id}`}
                  className={`border-b border-line last:border-0 transition-colors ${
                    destacado === lead.id ? 'bg-brand/15' : 'hover:bg-white/5'
                  }`}
                >
                    <td className="px-5 py-3">
                      <Link
                        to={`/leads/${lead.id}`}
                        onClick={() => {
                          try {
                            sessionStorage.setItem(LS_ULTIMO_LEAD, lead.id)
                          } catch {
                            // ignora ambientes sem sessionStorage
                          }
                        }}
                        className="font-semibold text-brand-d hover:underline"
                      >
                        {lead.nome}
                      </Link>
                    </td>
                    <td className="px-5 py-3">
                      {lead.placa_veiculo ? (
                        <button
                          type="button"
                          onClick={() => copiarPlaca(lead.id, lead.placa_veiculo!)}
                          className="inline-flex items-center gap-1.5 font-mono font-bold text-ink hover:text-brand-d"
                          title="Clique para copiar a placa"
                        >
                          {lead.placa_veiculo}
                          {placaCopiada === lead.id ? (
                            <span className="text-[10px] font-sans font-bold text-emerald-300">copiada</span>
                          ) : (
                            <Copy size={12} className="text-ink-4" />
                          )}
                        </button>
                      ) : (
                        <span className="text-ink-4">—</span>
                      )}
                    </td>
                    {/* 0091 — a operadora precisa saber ANTES de discar o que a
                        espera do outro lado. Fixo do RNTRC quase nunca atende, e
                        número já marcado como inválido não deveria ser tentado de
                        novo sem alguém ter conseguido um número novo. */}
                    <td className="px-5 py-3 text-ink-6">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {lead.telefone || <span className="text-ink-4">sem telefone</span>}
                        {lead.fone_cls === 10 && (
                          <span
                            className="badge bg-amber-500/15 text-amber-300 border-amber-500/30"
                            title="Telefone fixo do RNTRC. Costuma não atender — se tiver celular da frota, prefira ele."
                          >
                            fixo
                          </span>
                        )}
                        {lead.fora_de_area_em && (
                          <span
                            className="badge bg-amber-500/15 text-amber-300 border-amber-500/30"
                            title="Roda e afere em outra praça — fora do nosso alvo"
                          >
                            fora de área
                          </span>
                        )}
                        {lead.dono_trocou_em && (
                          <span
                            className="badge bg-sky-500/15 text-sky-300 border-sky-500/30"
                            title="Informou que não é mais o dono. Aguardando a troca de proprietário no cadastro."
                          >
                            trocou de dono
                          </span>
                        )}
                        {lead.nao_roda_em && (
                          <span
                            className="badge bg-zinc-500/20 text-zinc-300 border-zinc-500/40"
                            title={`Marcado como "não roda mais" em ${new Date(lead.nao_roda_em).toLocaleDateString('pt-BR')}. Fora da fila, dos vencimentos e do WhatsApp.`}
                          >
                            não roda mais
                          </span>
                        )}
                        {lead.telefone_invalido_em && (
                          <span
                            className="badge bg-rose-500/15 text-rose-300 border-rose-500/30"
                            title={`Marcado como número inválido em ${new Date(
                              lead.telefone_invalido_em,
                            ).toLocaleDateString('pt-BR')}. Volta para a fila se alguém atender ou se o número for trocado.`}
                          >
                            inválido
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-ink-6">
                      {lead.cidade ? `${lead.cidade}${lead.uf ? '/' + lead.uf : ''}` : '—'}
                    </td>
                    {/* Cliente da casa x cliente de concorrente. É o que decide o
                        canal: cliente recebe mensagem, concorrente se liga. */}
                    <td className="px-5 py-3">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {ehCliente(lead) ? (
                          <span className="badge bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
                            Cliente
                          </span>
                        ) : lead.autorizou_whatsapp ? (
                          <span className="badge bg-teal-500/15 text-teal-300 border-teal-500/30">
                            Autorizou
                          </span>
                        ) : lead.posto_afericao ? (
                          <span className="badge bg-slate-500/15 text-slate-400 border-slate-500/30" title={lead.posto_afericao}>
                            Concorrente
                          </span>
                        ) : (
                          <span className="text-ink-4 text-xs">—</span>
                        )}
                        {/* Saber que é frota ANTES de abrir a ficha muda o que ela
                            faz: uma conversa cobre a empresa inteira, e mandar uma
                            mensagem por placa é o que derruba o número. */}
                        {lead.empresa_nome && (
                          <span
                            className="badge bg-amber-500/15 text-amber-300 border-amber-500/30"
                            title={lead.empresa_nome}
                          >
                            Frota
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      {venc ? (
                        <span className={venc.classe}>{venc.texto}</span>
                      ) : (
                        <span className="text-ink-4">sem data</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <Badge className={STATUS_LEAD_CLASSES[lead.status]}>
                        {STATUS_LEAD_LABEL[lead.status]}
                      </Badge>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}

        {!loading && total > 0 && (
          <div className="px-5 py-3 border-t border-line text-sm text-ink-6 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span>
                Mostrando {inicio}–{fim} de {total} leads
              </span>
              {totalPaginas > MAX_QUADRADINHOS && (
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-ink-4">Ir para</span>
                  <input
                    value={irPara}
                    onChange={(e) => setIrPara(e.target.value.replace(/\D/g, ''))}
                    onKeyDown={(e) => e.key === 'Enter' && irParaPagina()}
                    inputMode="numeric"
                    placeholder={String(totalPaginas)}
                    aria-label={`Ir para a página (1 a ${totalPaginas})`}
                    className="w-14 px-2 py-1.5 border border-line rounded-lg text-sm text-center tabular-nums focus-ring outline-none bg-card"
                  />
                  <button
                    onClick={irParaPagina}
                    disabled={!irPara}
                    className="px-2.5 py-1.5 rounded-lg border border-line text-sm font-bold disabled:opacity-40 hover:bg-white/5"
                  >
                    Ir
                  </button>
                  <span className="text-xs text-ink-4">de {totalPaginas}</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-1.5">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={!temAnterior}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-line disabled:opacity-40 hover:bg-white/5"
                aria-label="Página anterior"
              >
                <ChevronLeft size={15} /> Anterior
              </button>

              {/* Números para pular direto. Com 19 páginas, "Próxima" 12 vezes
                  para chegar no meio é o que as operadoras reclamaram. */}
              {paginas.map((p, i) =>
                p === '…' ? (
                  <span key={`gap-${i}`} className="px-1.5 text-ink-4 select-none">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    onClick={() => setPage(p - 1)}
                    aria-current={p === page + 1 ? 'page' : undefined}
                    className={`w-9 h-9 flex items-center justify-center rounded-lg border text-sm font-bold tabular-nums transition-colors ${
                      p === page + 1
                        ? 'bg-brand text-[#04120a] border-brand'
                        : 'border-line text-ink-6 hover:bg-white/5'
                    }`}
                  >
                    {p}
                  </button>
                )
              )}

              <button
                onClick={() => setPage((p) => p + 1)}
                disabled={!temProxima}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-line disabled:opacity-40 hover:bg-white/5"
                aria-label="Próxima página"
              >
                Próxima <ChevronRight size={15} />
              </button>
            </div>
          </div>
        )}
      </div>

      {placaAferir && (
        <RegistrarAfericaoModal
          caminhoneiroId={placaAferir}
          onClose={() => setPlacaAferir(null)}
          onSaved={() => {
            setPlacaAferir(null)
            setPlacaAferida(true)
          }}
        />
      )}

      {showNovo && (
        <NovoLeadModal
          onClose={() => setShowNovo(false)}
          onCreated={(id, aferiuAqui) => {
            setShowNovo(false)
            // 07/11 — aferiu aqui: o Aferido já está registrado; a ficha é onde ela
            // completa o cadastro (CPF/CNPJ, chassi, RENAVAM, celular) e garante o
            // ponto de balcão. Sem isso o caminhão ficava "criado e esquecido".
            if (aferiuAqui && id) {
              navigate(`/leads/${id}`)
              return
            }
            carregar()
          }}
        />
      )}
    </div>
  )
}
