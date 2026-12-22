import { useState, type FormEvent } from 'react'
import { X, CheckCircle2, Building2, ClipboardCheck, Phone } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { CadastroDoLead } from '../lib/database.types'

// Marca que a aferição foi feita. A data vai para `data_ultima_afericao` — o MESMO
// campo que calcula o vencimento —, então o lead sai da fila agora e volta sozinho
// daqui a 2 anos, virando recompra. Também grava no histórico (canal 'presencial')
// para ficar registrado quem marcou e quando.
//
// Com "aferiu em outro posto" ligado, o caminhão sai da fila do mesmo jeito, mas o
// posto vira concorrente, o status volta a Novo e nada conta como aferição nossa
// (nem ponto, nem Produção). Antes disso o único jeito era marcar Aferido com uma
// nota — e o caminhão aparecia como cliente da casa sem ser.
//
// 0112 — O BALCÃO É O ÚNICO LUGAR ONDE O CADASTRO SAI DE GRAÇA. O caminhão está
// aqui, o dono com o documento na mão. Daqui a dois anos, quando a placa voltar
// para a fila, o que vale é ter o CPF (consulta no Inmetro, guia) e um telefone que
// seja DO DONO. Então, em cima da data, o modal mostra o que falta neste cadastro,
// com os campos ali mesmo. Regra combinada com o Emerson: NÃO obriga (campo
// obrigatório com o cliente esperando vira número inventado) e NÃO premia (pagar
// por esforço compra esforço, não resultado). Preenche se der, pula se não der.
// O que foi preenchido fica visível na Meta, por quem marcou — e o gestor cobra.
// O CPF entra por `salvar_dados_gru` (só escrita: a tela nunca o mostra de volta).
//
// 07/10 — CAMINHÃO DE FORA (conquista): a CNR7440 aferiu aqui e saiu com o
// telefone do RNTRC sem ninguém confirmar. Quem vem do concorrente é exatamente
// quem a gente não conhece — o número do cadastro é de quem dirige, não do dono.
// Para esses, o telefone deixa de ser uma caixinha opcional no meio do azul e
// vira a primeira pergunta, em destaque, com três respostas: é o número do dono,
// ele deu outro, ou não deu para confirmar. Precisa escolher uma para confirmar
// a aferição — mas "não consegui" é resposta válida (regra do Emerson: não
// obrigar número, porque número obrigado vira número inventado).
export default function RegistrarAfericaoModal({
  caminhoneiroId,
  cadastro,
  telefone,
  conquista = false,
  onClose,
  onSaved,
}: {
  caminhoneiroId: string
  cadastro?: CadastroDoLead | null
  telefone?: string | null
  conquista?: boolean
  onClose: () => void
  onSaved: () => void
}) {
  // Já vem preenchido com hoje, que é o caso normal — mas fica editável para
  // quando a funcionária registrar um serviço de ontem ou da semana passada.
  const [data, setData] = useState(() => {
    const d = new Date()
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
    return d.toISOString().slice(0, 10)
  })
  const [notas, setNotas] = useState('')
  const [outroPosto, setOutroPosto] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // O que falta, e os campos para completar. Tudo opcional.
  const faltando = cadastro?.faltando ?? []
  const faltaDoc = faltando.includes('CPF/CNPJ')
  const faltaChassi = faltando.includes('Chassi')
  // 22/12 — RENAVAM também aqui: era o único item do cadastro completo que o Aferido
  // não pedia (vem da importação, mas nem sempre com 11 dígitos), e sem ele o ponto
  // de balcão não sai "na hora".
  const faltaRenavam = faltando.includes('RENAVAM (11 dígitos)')
  const [renavam, setRenavam] = useState('')
  const faltaAno = false // ano não entra na definição de completo; o GRU pede à parte
  const faltaFone = faltando.includes('Telefone confirmado')
  const [doc, setDoc] = useState('')
  const [chassi, setChassi] = useState('')
  const [foneOk, setFoneOk] = useState(false)
  const [foneNovo, setFoneNovo] = useState('')
  // Conquista: a resposta sobre o celular. null = ainda não respondeu.
  type RespostaFone = 'mesmo' | 'outro' | 'nao_deu'
  const [respFone, setRespFone] = useState<RespostaFone | null>(null)
  const perguntaFone = conquista && faltaFone && !outroPosto

  const hoje = (() => {
    const d = new Date()
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
    return d.toISOString().slice(0, 10)
  })()

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (data > hoje) {
      setError('A data da aferição não pode ser no futuro.')
      return
    }
    if (perguntaFone && respFone === null) {
      setError('Antes de confirmar: o celular do cadastro é do dono? Escolha uma das três respostas.')
      return
    }
    if (perguntaFone && respFone === 'outro' && foneNovo.replace(/\D/g, '').length < 10) {
      setError('Digite o número que ele deu, com DDD.')
      return
    }
    setSaving(true)
    setError(null)

    // 0112 — primeiro o cadastro (se ela preencheu algo), depois a aferição. Se o
    // cadastro falhar (CPF com dígito a menos, por exemplo), a aferição NÃO é
    // gravada ainda: ela corrige ou apaga o campo e confirma de novo. Melhor do
    // que gravar a aferição e perder o dado que estava na mão.
    if (!outroPosto) {
      if (renavam.trim() && renavam.replace(/\D/g, '').length !== 11) {
        setSaving(false)
        setError('O RENAVAM tem 11 dígitos — confira no CRLV.')
        return
      }
      if (doc.trim() || chassi.trim() || renavam.trim()) {
        // 0122 — salvar_cadastro cobre os três (CPF/CNPJ, chassi, RENAVAM); vazio não mexe.
        const { error: e1 } = await supabase.rpc('salvar_cadastro', {
          p_lead: caminhoneiroId,
          p_documento: doc.trim() || null,
          p_chassi: chassi.trim() || null,
          p_renavam: renavam.trim() || null,
        })
        if (e1) {
          setSaving(false)
          setError(e1.message)
          return
        }
      }
      const confirmarFone = perguntaFone ? respFone === 'mesmo' || respFone === 'outro' : foneOk
      if (confirmarFone) {
        const { error: e2 } = await supabase.rpc('confirmar_telefone', {
          p_lead: caminhoneiroId,
          p_telefone: respFone === 'outro' || (!perguntaFone && foneOk) ? foneNovo.trim() || null : null,
        })
        if (e2) {
          setSaving(false)
          setError(e2.message)
          return
        }
      }
    }

    // Vai por RPC, e não por update direto, por um motivo concreto: ao gravar a data
    // de hoje o vencimento pula para daqui a 2 anos e o lead SAI da janela da
    // operadora. O Postgres então recusa o update — não se atualiza uma linha para
    // a invisibilidade. A RPC valida a permissão pela mesma regra e grava.
    // De quebra, lead + histórico viram uma operação atômica.
    const { error: rpcError } = outroPosto
      ? await supabase.rpc('registrar_afericao_fora', {
          p_lead: caminhoneiroId,
          p_data: data,
          p_notas: notas.trim() || null,
        })
      : await supabase.rpc('registrar_afericao', {
          p_lead: caminhoneiroId,
          p_data: data,
          p_notas: notas.trim() || null,
          p_marcar_aferido: true,
        })

    if (rpcError) {
      setSaving(false)
      setError(rpcError.message)
      return
    }

    setSaving(false)
    onSaved()
  }

  const temFaltas = !outroPosto && (faltaDoc || faltaChassi || faltaRenavam || (faltaFone && !perguntaFone) || faltaAno)
  // 0114 — o cadastro perfeito no balcão vale 1 ponto quando o caminhão veio sozinho.
  // A tela não sabe se houve contato nos 45 dias (o banco decide); diz o que é verdade sempre.
  const avisoPonto = !outroPosto && (temFaltas || perguntaFone)
  const inputCls = 'w-full px-3 py-2 border border-line rounded-xl text-sm focus-ring outline-none'

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
      <div className="card w-full max-w-md p-6 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-extrabold text-ink flex items-center gap-2">
            <CheckCircle2 size={18} className="text-lucro" />
            Registrar aferição
          </h2>
          <button onClick={onClose} className="text-ink-4 hover:text-ink">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-ink-4 mb-4">
          {outroPosto
            ? 'O caminhão sai da fila por 2 anos como cliente do concorrente. Não conta como aferição nossa nem gera ponto.'
            : 'O certificado passa a valer por 2 anos a partir desta data, e o lead volta para a fila quando estiver perto de vencer.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-3">
          {/* 07/10 — caminhão de fora: o celular é a primeira pergunta, em destaque. */}
          {perguntaFone && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-amber-200">
                <Phone size={15} /> Caminhão novo na casa — confirme o celular do dono
              </div>
              <p className="text-[11px] text-ink-4 leading-snug">
                O número do cadastro veio do RNTRC e costuma ser de quem dirige, não de quem decide. Ele está aqui: pergunte.
                Daqui a dois anos é por esse número que a gente chama ele de volta.
              </p>
              <div className="space-y-1.5 text-sm">
                {([
                  { v: 'mesmo' as const, t: `O número ${telefone || 'do cadastro'} é do dono`, d: 'Confirma e segue.' },
                  { v: 'outro' as const, t: 'Ele deu outro número', d: 'Digite abaixo; o cadastro é atualizado.' },
                  { v: 'nao_deu' as const, t: 'Não deu para confirmar', d: 'Tudo bem — fica anotado que falta.' },
                ]).map((o) => (
                  <label key={o.v} className={`flex items-start gap-2 rounded-lg border p-2 cursor-pointer ${respFone === o.v ? 'border-amber-400/60 bg-amber-500/10' : 'border-line'}`}>
                    <input type="radio" name="respFone" checked={respFone === o.v} onChange={() => { setRespFone(o.v); setError(null) }} className="mt-0.5" />
                    <span>
                      <span className="font-bold">{o.t}</span>
                      <span className="block text-[11px] text-ink-4">{o.d}</span>
                    </span>
                  </label>
                ))}
                {respFone === 'outro' && (
                  <input value={foneNovo} onChange={(e) => setFoneNovo(e.target.value)} inputMode="tel" placeholder="DDD + número" className={inputCls} autoFocus />
                )}
              </div>
            </div>
          )}

          {avisoPonto && (
            <p className="text-[11px] text-teal-300 bg-teal-500/10 border border-teal-500/30 rounded-xl px-3 py-2 leading-snug">
              <b>Cadastro perfeito vale 1 ponto</b> quando o caminhão veio sem ninguém ter ligado ou mandado mensagem antes: CPF ou CNPJ, chassi, RENAVAM de 11 dígitos
              e o celular do dono confirmado (com WhatsApp). O ponto é de quem clica Aferido.
            </p>
          )}

          {/* 0112 — o que falta, em cima, com os campos. Some quando não falta nada
              (ou quando é aferição no concorrente: não há cadastro a aproveitar). */}
          {temFaltas && (
            <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold text-sky-200">
                <ClipboardCheck size={15} /> Ele está aqui — aproveite para completar o cadastro
              </div>
              <p className="text-[11px] text-ink-4 leading-snug">
                Faltam: {faltando.filter((f) => !(perguntaFone && f === 'Telefone confirmado')).join(', ')}. O que você preencher agora vale daqui a dois anos, quando este
                caminhão voltar para a fila.
              </p>
              {faltaDoc && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-ink-4 mb-1">CPF ou CNPJ do dono (só números)</label>
                  <input value={doc} onChange={(e) => setDoc(e.target.value.replace(/\D/g, '').slice(0, 14))} inputMode="numeric" placeholder="11 ou 14 dígitos" className={inputCls} autoFocus />
                </div>
              )}
              {faltaChassi && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-ink-4 mb-1">Chassi (como está no CRLV)</label>
                  <input value={chassi} onChange={(e) => setChassi(e.target.value.toUpperCase())} placeholder="17 caracteres" className={inputCls} autoFocus={!faltaDoc} />
                </div>
              )}
              {faltaRenavam && (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide text-ink-4 mb-1">RENAVAM (11 dígitos, no CRLV)</label>
                  <input value={renavam} onChange={(e) => setRenavam(e.target.value.replace(/\D/g, '').slice(0, 11))} inputMode="numeric" placeholder="11 dígitos" className={inputCls} autoFocus={!faltaDoc && !faltaChassi} />
                </div>
              )}
              {faltaFone && !perguntaFone && (
                <div className="space-y-1.5">
                  <label className="flex items-start gap-2 text-sm cursor-pointer select-none">
                    <input type="checkbox" checked={foneOk} onChange={(e) => setFoneOk(e.target.checked)} className="mt-0.5" />
                    <span>
                      <span className="font-bold flex items-center gap-1"><Phone size={13} /> Confirmei o telefone com o dono</span>
                      <span className="block text-[11px] text-ink-4">
                        Cadastro: {telefone || 'sem telefone'}. Se ele deu outro número, digite abaixo.
                      </span>
                    </span>
                  </label>
                  {foneOk && (
                    <input value={foneNovo} onChange={(e) => setFoneNovo(e.target.value)} inputMode="tel" placeholder="Outro número? DDD + número (opcional)" className={inputCls} />
                  )}
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
              Data da aferição *
            </label>
            <input
              type="date"
              required
              max={hoje}
              value={data}
              onChange={(e) => setData(e.target.value)}
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wide text-ink-4 mb-1">
              Observações
            </label>
            <textarea
              value={notas}
              onChange={(e) => setNotas(e.target.value)}
              rows={2}
              placeholder="Opcional — nº do certificado, quem atendeu, etc."
              className={`${inputCls} resize-none`}
            />
          </div>

          <label
            className={`flex items-start gap-2 p-3 rounded-xl border text-sm cursor-pointer select-none ${
              outroPosto ? 'border-warn bg-warn/10' : 'border-line'
            }`}
          >
            <input
              type="checkbox"
              checked={outroPosto}
              onChange={(e) => setOutroPosto(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              <span className="font-bold flex items-center gap-1">
                <Building2 size={14} /> Aferiu em outro posto
              </span>
              <span className="block text-xs text-ink-4">
                O motorista disse que já renovou no concorrente. Tira da fila sem marcar como cliente nosso.
              </span>
            </span>
          </label>

          {error && <p className="text-sm text-danger">{error}</p>}

          <button
            type="submit"
            disabled={saving}
            className={`w-full py-2.5 rounded-xl font-bold text-sm transition-colors disabled:opacity-60 ${
              outroPosto
                ? 'bg-warn text-[#04120a] hover:bg-warn/90'
                : 'bg-brand text-[#04120a] hover:bg-brand-d'
            }`}
          >
            {saving ? 'Salvando…' : outroPosto ? 'Registrar aferição no concorrente' : 'Confirmar aferição'}
          </button>
        </form>
      </div>
    </div>
  )
}
