import { useState } from 'react'
import { X, ClipboardList, Phone } from 'lucide-react'
import { supabase } from '../lib/supabase'
import type { LeadComEmpresa } from '../lib/database.types'

// 0122 — "Completar cadastro" na ficha: caminhão (RENAVAM, chassi, ano, modelo, RNTRC)
// e proprietário (CPF/CNPJ, cidade/UF, endereço, CEP, e-mail). Até aqui esses campos só
// entravam pela importação ou, parte deles, no modal do Aferido e no Emitir GRU — e um
// caminhão que acabou de passar pelo balcão (já aferido hoje) não tinha onde ser
// completado. Nome e telefone ficam nos lápis da ficha; "telefone confirmado" continua
// sendo marcado no Aferido (é a confirmação na frente do dono, não um campo).
//
// O CPF/CNPJ NUNCA chega aqui (regra 0097): a ficha só sabe se está preenchido, pelo
// `cadastro.faltando`. Vazio = "não mexe": o banco só grava o que vier preenchido.
// Não pontua — o ponto de balcão é do Aferido com cadastro perfeito.
//
// 22/12 (Raphael): o CELULAR do dono também entra aqui, com a marcação "confirmei com o
// dono" — é o `confirmar_telefone`, o mesmo do Aferido. Celular trocado sem confirmar
// só atualiza o número (como o lápis da ficha).

const inputCls = 'w-full px-3 py-2 border border-line rounded-xl text-sm focus-ring outline-none'
const labelCls = 'block text-xs font-bold uppercase tracking-wide text-ink-4 mb-1'

export default function CompletarCadastroModal({
  lead,
  onClose,
  onSaved,
}: {
  lead: LeadComEmpresa
  onClose: () => void
  onSaved: () => void
}) {
  const faltaDoc = !!lead.cadastro && lead.cadastro.faltando.includes('CPF/CNPJ')
  const [doc, setDoc] = useState('')
  const [renavam, setRenavam] = useState(lead.renavam ?? '')
  const [chassi, setChassi] = useState(lead.chassi ?? '')
  const [ano, setAno] = useState(lead.ano_fabricacao ? String(lead.ano_fabricacao) : '')
  const [modelo, setModelo] = useState(lead.modelo_veiculo ?? '')
  const [rntrc, setRntrc] = useState(lead.rntrc ?? '')
  const [cidade, setCidade] = useState(lead.cidade ?? '')
  const [uf, setUf] = useState(lead.uf ?? '')
  const [endereco, setEndereco] = useState(lead.endereco ?? '')
  const [cep, setCep] = useState(lead.cep ?? '')
  const [email, setEmail] = useState(lead.email ?? '')
  const [celular, setCelular] = useState((lead.telefone ?? '').replace(/\D/g, ''))
  const [confirmado, setConfirmado] = useState(false)
  const faltaConfirmar = !!lead.cadastro && lead.cadastro.faltando.includes('Telefone confirmado')
  const [saving, setSaving] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  // Só o que mudou vai para o banco — o resto segue como está.
  function soSeMudou(novo: string, atual: string | null | undefined): string | null {
    const n = novo.trim()
    if (!n) return null
    return n === (atual ?? '') ? null : n
  }

  async function salvar() {
    setErro(null)
    const ren = renavam.replace(/\D/g, '')
    if (ren && ren.length !== 11) {
      setErro('O RENAVAM tem 11 dígitos — confira no CRLV.')
      return
    }
    const d = doc.replace(/\D/g, '')
    if (d && d.length !== 11 && d.length !== 14) {
      setErro('CPF tem 11 dígitos e CNPJ 14.')
      return
    }
    const anoNum = ano.trim() ? Number(ano.trim()) : null
    if (anoNum !== null && (Number.isNaN(anoNum) || anoNum < 1950 || anoNum > 2100)) {
      setErro('Ano de fabricação inválido.')
      return
    }
    const cel = celular.replace(/\D/g, '')
    const celAtual = (lead.telefone ?? '').replace(/\D/g, '')
    if (cel && cel.length !== 11) {
      setErro('Celular com DDD tem 11 dígitos.')
      return
    }
    if (confirmado && !cel) {
      setErro('Para confirmar, informe o celular.')
      return
    }
    setSaving(true)
    // Celular: confirmado com o dono → confirmar_telefone (grava número e marca);
    // só trocado → atualiza o número, como o lápis da ficha.
    if (confirmado) {
      const { error: e1 } = await supabase.rpc('confirmar_telefone', { p_lead: lead.id, p_telefone: cel })
      if (e1) {
        setSaving(false)
        setErro(e1.message)
        return
      }
    } else if (cel && cel !== celAtual) {
      const { error: e2 } = await supabase.from('caminhoneiros').update({ telefone: cel }).eq('id', lead.id)
      if (e2) {
        setSaving(false)
        setErro(e2.message)
        return
      }
    }
    const { error } = await supabase.rpc('salvar_cadastro', {
      p_lead: lead.id,
      p_documento: d || null,
      p_renavam: soSeMudou(ren, lead.renavam),
      p_chassi: soSeMudou(chassi.toUpperCase().replace(/\s+/g, ''), lead.chassi),
      p_ano_fabricacao: anoNum !== null && anoNum !== (lead.ano_fabricacao ?? null) ? anoNum : null,
      p_modelo: soSeMudou(modelo, lead.modelo_veiculo),
      p_rntrc: soSeMudou(rntrc.replace(/\D/g, ''), lead.rntrc),
      p_cidade: soSeMudou(cidade, lead.cidade),
      p_uf: soSeMudou(uf.toUpperCase(), lead.uf),
      p_endereco: soSeMudou(endereco, lead.endereco),
      p_cep: soSeMudou(cep.replace(/\D/g, ''), lead.cep),
      p_email: soSeMudou(email, lead.email),
    })
    setSaving(false)
    if (error) {
      setErro(error.message)
      return
    }
    onSaved()
    onClose()
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
      <div className="card w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-extrabold text-ink flex items-center gap-2">
            <ClipboardList size={18} className="text-brand" /> Completar cadastro{lead.placa_veiculo ? ` — ${lead.placa_veiculo}` : ''}
          </h2>
          <button onClick={onClose} className="text-ink-4 hover:text-ink">
            <X size={18} />
          </button>
        </div>
        <p className="text-xs text-ink-4 mb-4">
          Copie do CRLV. O que você deixar em branco não muda. O nome é pelo lápis da ficha.
        </p>

        {lead.cadastro && !lead.cadastro.completo && (
          <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            Falta: {lead.cadastro.faltando.join(', ')}.
          </div>
        )}

        <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-2">Caminhão</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
          <div>
            <label className={labelCls}>Placa</label>
            <input value={lead.placa_veiculo ?? ''} readOnly className={`${inputCls} opacity-60`} />
          </div>
          <div>
            <label className={labelCls}>RENAVAM (11 dígitos)</label>
            <input value={renavam} onChange={(e) => setRenavam(e.target.value.replace(/\D/g, '').slice(0, 11))} inputMode="numeric" className={inputCls} autoFocus={!faltaDoc} />
          </div>
          <div>
            <label className={labelCls}>Chassi (como está no CRLV)</label>
            <input value={chassi} onChange={(e) => setChassi(e.target.value.toUpperCase().replace(/\s+/g, ''))} maxLength={23} placeholder="17 caracteres" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Ano de fabricação</label>
            <input value={ano} onChange={(e) => setAno(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Modelo</label>
            <input value={modelo} onChange={(e) => setModelo(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>RNTRC</label>
            <input value={rntrc} onChange={(e) => setRntrc(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className={inputCls} />
          </div>
        </div>

        <p className="text-xs font-bold uppercase tracking-wide text-ink-4 mb-2">Proprietário</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Celular (com DDD)</label>
            <input
              value={celular}
              onChange={(e) => setCelular(e.target.value.replace(/\D/g, '').slice(0, 11))}
              inputMode="tel"
              placeholder="11 dígitos"
              className={inputCls}
            />
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 text-sm text-ink-6 cursor-pointer">
              <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} className="accent-brand" />
              <span className="flex items-center gap-1.5">
                <Phone size={14} /> Confirmei este celular com o dono
              </span>
            </label>
          </div>
          {faltaConfirmar && !confirmado && (
            <p className="sm:col-span-2 text-xs text-ink-4 -mt-1">
              O cadastro só fica completo com o celular confirmado na frente do dono — marque a caixa se você conferiu com ele.
            </p>
          )}
          <div className="sm:col-span-2">
            <label className={labelCls}>CPF ou CNPJ</label>
            <input
              value={doc}
              onChange={(e) => setDoc(e.target.value.replace(/\D/g, '').slice(0, 14))}
              inputMode="numeric"
              placeholder={faltaDoc ? '11 ou 14 dígitos' : 'Já cadastrado — digite só para trocar'}
              className={inputCls}
              autoFocus={faltaDoc}
            />
          </div>
          <div>
            <label className={labelCls}>Cidade</label>
            <input value={cidade} onChange={(e) => setCidade(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>UF</label>
            <input value={uf} onChange={(e) => setUf(e.target.value.toUpperCase().slice(0, 2))} maxLength={2} className={inputCls} />
          </div>
          <div className="sm:col-span-2">
            <label className={labelCls}>Endereço</label>
            <input value={endereco} onChange={(e) => setEndereco(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>CEP</label>
            <input value={cep} onChange={(e) => setCep(e.target.value.replace(/\D/g, '').slice(0, 8))} inputMode="numeric" className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>E-mail</label>
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" className={inputCls} />
          </div>
        </div>

        {erro && <p className="text-sm text-danger mt-3">{erro}</p>}

        <div className="flex justify-end gap-2 mt-5">
          <button onClick={onClose} className="border border-line bg-card text-ink-6 text-sm font-bold px-3.5 py-2 rounded-xl hover:bg-white/5">
            Cancelar
          </button>
          <button
            onClick={salvar}
            disabled={saving}
            className="bg-brand text-[#04120a] text-sm font-bold px-3.5 py-2 rounded-xl hover:bg-brand-d disabled:opacity-60"
          >
            {saving ? 'Salvando…' : 'Salvar cadastro'}
          </button>
        </div>
      </div>
    </div>
  )
}
