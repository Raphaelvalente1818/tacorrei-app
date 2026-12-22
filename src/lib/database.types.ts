// Tipos manuais alinhados à migration 0001_init.sql
// (podem ser substituídos depois por `supabase gen types typescript`)

export type StatusLead =
  | 'novo'
  | 'mensagem_enviada'
  | 'contatado'
  | 'sem_resposta'
  | 'agendado'
  | 'aferido'
  | 'recusado'
  | 'invalido'

export type OrigemLead = 'indicacao' | 'campanha' | 'cold_call' | 'site' | 'whatsapp' | 'outro'

export type ResultadoLigacao =
  | 'atendeu'
  | 'nao_atendeu'
  | 'numero_invalido'
  | 'recusou'
  | 'agendou'
  | 'reagendar'
  | 'whatsapp_enviado'
  | 'aferido'
  // 0095 — dois desfechos que a operadora ouve no telefone e que mudam o lead:
  // 'aferiu_fora'  → ele já aferiu no concorrente; grava data e posto, sai da fila 2 anos.
  // 'fora_de_area' → este caminhão roda e afere em outra praça; não é nosso alvo.
  | 'aferiu_fora'
  | 'fora_de_area'
  // 0101 — a pessoa atendeu e disse que vendeu o caminhão, mas o cadastro do
  // Inmetro ainda mostra ela. Sai da fila e do WhatsApp; continua achável pela
  // busca por placa, e volta sozinho quando a importação trouxer outro documento.
  | 'dono_trocou'
  // 0119 — o caminhão bateu / saiu de operação. Sai da fila, dos vencimentos e do
  // WhatsApp; continua achável pela placa. Cai sozinho se aparecer aferição nova.
  | 'nao_roda_mais'
  // Colhido na ligação: "pode me mandar no WhatsApp?". É o consentimento que
  // libera a mensagem para quem é cliente de concorrente.
  | 'autorizou_whatsapp'
  // Anotação do próprio app (troca de proprietário), não uma ação da operadora.
  | 'atualizacao'

// 'presencial' = o cliente veio e o serviço foi feito (botão "Aferido" na ficha).
// 'sistema' = o app registrou sozinho.
export type CanalContato =
  | 'ligacao_ativa' | 'ligacao_passiva' | 'whatsapp' | 'presencial' | 'sistema'

export type StatusAgendamento = 'agendado' | 'confirmado' | 'realizado' | 'cancelado' | 'nao_compareceu'

export interface Caminhoneiro {
  id: string
  nome: string
  telefone: string
  telefone_e164: string | null
  cidade: string | null
  uf: string | null
  placa_veiculo: string | null
  modelo_veiculo: string | null
  origem: OrigemLead
  status: StatusLead
  observacoes: string | null
  responsavel_id: string | null
  rntrc: string | null
  data_ultima_afericao: string | null
  data_ultimo_whatsapp: string | null
  tem_tacografo: boolean
  whatsapp_invalido: boolean
  unidade_id: string
  // Onde o veículo fez a ÚLTIMA aferição (coluna W da base do RNTRC).
  // Separa cliente da casa de cliente de concorrente — e isso decide o canal.
  posto_afericao: string | null
  // Calculado no banco (posto_do_grupo, 0086): o posto da última aferição é de uma
  // unidade do nosso grupo. Vem na fila (fila_leads) e na ficha (obter_lead); o
  // front não tem mais nome de posto escrito.
  nosso?: boolean
  // "Pode me mandar no WhatsApp?" dito na ligação. Sem isso, cliente de
  // concorrente não recebe mensagem.
  autorizou_whatsapp: boolean
  autorizado_em: string | null
  autorizado_por: string | null
  // 0116 — última ligação ativa "não atendeu" que ainda vale (30 dias; na frota,
  // a da empresa ou de qualquer caminhão dela). Calculado no banco, vem em
  // `obter_lead`. Com isso o WhatsApp libera mesmo sem "autorizou": quase ninguém
  // atende o celular, e exigir a autorização só travava quem registrava a verdade.
  tentou_ligar_em?: string | null
  // Frota a que o caminhão pertence. Null = autônomo, um dono um caminhão.
  empresa_id: string | null
  // 0091 — a classe do telefone DESTE lead, calculada pelo banco:
  // 11 = celular, 10 = fixo, 0 = não dá para discar.
  fone_cls?: number
  // 0091 — por onde dá para falar com ele hoje: o melhor entre o telefone do lead
  // (se não estiver queimado) e o da frota. É por isto que a fila ordena.
  fone?: number
  // 0091 — quando alguém registrou "número inválido". Enquanto estiver preenchido
  // o lead sai da fila do dia; volta sozinho se atenderem ou se o número mudar.
  telefone_invalido_em: string | null
  // 0095 — este caminhão roda e afere em outra praça: sai da fila, mas continua
  // visível no filtro "Fora de área". Desmarcar é `desmarcar_fora_de_area`.
  fora_de_area_em: string | null
  fora_de_area_por?: string | null
  // 0101 — informou que não é mais o dono. O cadastro é que está velho, não o lead.
  dono_trocou_em: string | null
  dono_trocou_por?: string | null
  // 0119 — informou que o caminhão não roda mais (bateu, parou). Sai de tudo que
  // é "a trabalhar"; desmarcar é `desmarcar_nao_roda_mais`, e cai sozinho quando
  // aparece uma aferição com data igual ou posterior à marca.
  nao_roda_em?: string | null
  nao_roda_por?: string | null
  // 0105 — dados que a guia do Inmetro pede e que só estão no CRLV. Preenchidos
  // no balcão (EmitirGruModal / RegistrarAfericaoModal) ou pela importação.
  chassi?: string | null
  ano_fabricacao?: number | null
  // 0122 — endereço do dono (CRLV); editáveis pelo "completar cadastro" da ficha.
  endereco?: string | null
  cep?: string | null
  email?: string | null
  renavam: string | null
  // 0112 — "é este mesmo o número do dono?", confirmado com ele na frente. Cai
  // sozinho se o telefone mudar por importação.
  telefone_confirmado_em?: string | null
  // 0097 — NÃO existe campo `documento` aqui de propósito. A coluna existe no
  // banco (CPF do autônomo / CNPJ do dono) e é usada só pelo servidor: para
  // agrupar caminhões do mesmo dono e para consultar o Inmetro por documento.
  // `obter_lead`, `fila_leads` e `buscar_por_placa` removem a chave antes de
  // devolver. Se um dia ela aparecer numa tela, é bug — não recurso.
  created_at: string
  updated_at: string
}

// 'contrato'  → fora da fila; o caminho é a relação mensal na aba Empresas.
// 'prospecto' → frota que ainda afere no concorrente (ou em ninguém). Continua
//               na fila e é trabalhada — mas como UMA abordagem, não N.
export type SituacaoEmpresa = 'contrato' | 'prospecto'

export interface Empresa {
  id: string
  unidade_id: string
  cnpj: string | null
  nome: string
  contato: string | null
  telefone: string | null
  situacao: SituacaoEmpresa
  ativo: boolean
  observacoes: string | null
  created_at: string
  updated_at: string
}

// Um caminhão da frota, como vem dentro de `obter_lead`.
export interface VeiculoDaFrota {
  id: string
  placa: string | null
  venc: string | null
  // Dias até vencer. Negativo = já venceu. É o que decide quem entra na mesma
  // conversa e quem fica para uma abordagem futura.
  dias: number | null
  este: boolean
}

// A frota vista de dentro da ficha de um caminhão dela.
export interface EmpresaDoLead {
  id: string
  nome: string
  cnpj: string | null
  contato: string | null
  telefone: string | null
  situacao: SituacaoEmpresa
  agrupamento_dias: number
  // "Herda o melhor": se UM caminhão da frota já aferiu conosco, a pessoa que
  // atende o telefone nos conhece. O opt-in é dela, não da placa.
  // `ja_e_cliente` responde "pode receber mensagem?" (nosso OU autorizou) — o
  // nome envelheceu mal. 0103 separa: `algum_nosso` é cliente de verdade;
  // `algum_autorizou` é quem consentiu na ligação sem nunca ter aferido conosco.
  ja_e_cliente: boolean
  algum_nosso?: boolean
  algum_autorizou?: boolean
  veiculos: VeiculoDaFrota[]
}

// 14/09 — a aferição que aconteceu no CONCORRENTE, quando a operadora registrou
// isso numa ligação. `era_nosso` vem de `historico_posto`: houve fuga, ou seja,
// ele era cliente da casa e foi embora. É o que decide a cor do selo na ficha —
// vermelho para perda, âmbar para quem sempre foi do concorrente.
export interface AfericaoFora {
  data: string | null
  registrado_em: string
  era_nosso: boolean
}

// O que `obter_lead` devolve: o caminhão e, quando ele é de frota, a frota junto.
// 0112 — o que falta no cadastro deste caminhão, na definição única do banco
// (`faltas_cadastro`): CPF/CNPJ, chassi, placa, RENAVAM de 11 e telefone
// confirmado. Visível na ficha, no Aferido e na Meta; não pontua.
export interface CadastroDoLead {
  completo: boolean
  faltando: string[]
}

export type LeadComEmpresa = Caminhoneiro & {
  empresa?: EmpresaDoLead | null
  afericao_fora?: AfericaoFora | null
  cadastro?: CadastroDoLead | null
}

export interface Ligacao {
  id: string
  // Uma das duas está preenchida (o banco garante isso na `ligacoes_alvo_ck`):
  // contato de caminhão tem `caminhoneiro_id`; contato com o gestor de uma frota
  // tem `empresa_id` e vale para todas as placas dela.
  caminhoneiro_id: string | null
  empresa_id: string | null
  operador_id: string | null
  resultado: ResultadoLigacao
  canal: CanalContato
  duracao_segundos: number | null
  notas: string | null
  proxima_acao_em: string | null
  created_at: string
}

export interface Agendamento {
  id: string
  caminhoneiro_id: string
  ligacao_id: string | null
  data_hora: string
  local: string | null
  status: StatusAgendamento
  observacoes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface EquipeMembro {
  user_id: string
  nome: string
  // 'admin' = Raphael/Emerson (tudo, todas as unidades)
  // 'admin_unidade' = dono/gerente de UMA unidade
  // 'operador' = a fila do dia
  papel: 'admin' | 'admin_unidade' | 'operador'
  ativo: boolean
  unidade_id: string | null
  email: string | null
  created_at: string
}

export interface Unidade {
  id: string
  nome: string
  // 0096 — a régua do gestor da unidade: quantos dias à frente ele enxerga
  // (janela_gestor_dias, padrão 60) e até onde vai o caminhão que entra de
  // carona na frota (agrupamento_gestor_dias, padrão 365). A operadora continua
  // com janela_dias/piso_dias. Só o admin geral grava estes dois.
  janela_gestor_dias?: number
  agrupamento_gestor_dias?: number
  // Marca, endereço e os textos variáveis das mensagens (0085). Vêm do banco;
  // o que estiver vazio cai no padrão do código (MENSAGEM_PADRAO em AuthContext).
  marca?: string | null
  endereco?: string | null
  telefone?: string | null
  msg_credencial?: string | null
  msg_convite_vencido?: string | null
  msg_convite_a_vencer?: string | null
  msg_aviso_contrato?: string | null
}

// O que a mensagem de WhatsApp precisa saber da unidade, já com os padrões aplicados.
export interface ConfigMensagem {
  marca: string
  endereco: string
  telefone: string | null
  credencial: string
  conviteVencido: string
  conviteAVencer: string
  avisoContrato: string
}

// Placeholder mínimo para satisfazer o generic do supabase-js.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Database = any
