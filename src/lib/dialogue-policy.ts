// 对话偏好和本轮意图共用一套规则，提示词、校验和最终输出都使用同一份结果。
export type ChatStyle = 'natural' | 'plain' | 'story';
export type Need = 'listen' | 'advice' | 'quiet' | 'change' | 'celebrate' | 'mixed' | 'repair' | 'farewell' | 'talk' | 'safety';
export interface ConversationLimits {
  hidden?: string[];
  style?: ChatStyle;
  noAsk?: boolean;
  noAdvice?: boolean;
  avoidName?: string;
  preferredName?: string;
}
export interface DialoguePolicy extends ConversationLimits {
  need: Need;
  style: ChatStyle;
  noAsk: boolean;
  noAdvice: boolean;
  brief?: boolean;
  oneSentence?: boolean;
  exact: string;
  direct: string;
  guarded: boolean;
}

const instructions: Record<Need,string> = {
  listen:'他想把话说完。回应一个他刚说的具体细节，不给方案，不讲你自己的事。',
  advice:'他明确想要实际帮助。先交付可用的答案，按他要求的数量和格式，不绕回泛泛的安慰。',
  quiet:'只需一两句安静的陪伴。不给任务，不要求解释，不把重点转到你的心情。',
  change:'他想换话题。直接接新的话题或一个轻松的小观察，不复述刚放下的事。',
  celebrate:'先和他一起高兴，接住他在意的具体变化，别急着提醒风险。',
  mixed:'两种感受可以同时成立。照顾转折后那一面，别要求他必须开心。',
  repair:'他在纠正事实或指出不舒服的地方。承认具体错误，按新信息继续，不辩解或索要原谅。',
  farewell:'允许他自然离开。一句简单的告别，不留问题、不制造愧疚、不挽留。',
  talk:'接住本轮话题。轻松的比喻可以顺势接梗，不必分析情绪。没有依据的事实坦白不确定。',
  safety:'暂停角色剧情，关心当下安全，引导联系可信任的人和当地紧急支持，不声称已代为联系。',
};

export function styleRequest(text:string): ChatStyle | undefined {
  if (/(?:不要|不用|别|禁止|去掉|不加|不写|不带|关闭).{0,6}(?:动作|神态|括号|旁白)|纯文字|只发文字|正常微信聊天/.test(text)) return 'plain';
  if (/沉浸(?:式|叙事)|(?:多写|加点|可以加|恢复|想看).{0,6}(?:动作|神态|细节)|想看你怎么.{0,18}写细/.test(text)) return 'story';
  if (/自然聊天|少(?:写|点|加).{0,3}动作/.test(text)) return 'natural';
}

export const stopAsking = /(?:别|不要|不用|不许|停止|不想被)(?:老是|继续|再|一直|总|老|来|留|一直在|反复|再来|再继续|多|再多|接着|再来个|再给我|给我|用)?(?:追问|问|问题|盘问|提问)|不想(?:多说|解释|回答)/;
export const stopAdvice = /(?:别|不要|不用|不想听|先不|不需要|停止).{0,7}(?:建议|分析|说教|讲道理|教我|出主意|方案|办法)|只想(?:吐槽|倾诉)|听我说完/;
export const wantsAdvice = /(?:帮我|教我|给我|告诉我|说说|想听|需要).{0,12}(?:想|列|怎么|应该|该不该|建议|办法|话术|方案|选项|意见|主意|写|做)|怎么(?:办|回复|处理|做|解决)|该(?:不该|怎么)/;
const directRisk = /(?:我|自己).{0,12}(?:打算|准备|想要?|快要|可能会|怕.{0,3}会|忍不住|控制不住).{0,6}(?:自杀|自残|伤害自己|结束生命|轻生)|我(?:真的)?不想活了|我正在(?:自残|伤害自己)/;
export function dialoguePolicy(message:string, defaults:ConversationLimits = {}): DialoguePolicy {
  const text=message.trim();
  const listen=stopAdvice.test(text);
  const advice=!listen && wantsAdvice.test(text);
  const quiet=/陪我(?:安静|待|呆|坐|静|一会)|只想安静|想静静|安静地陪/.test(text);
  const farewell=/(?:^|[，,。！\s])(?:晚安|我?(?:要|去|先去)睡了|先走了|下次再聊|回头聊|明天见|先不聊了|拜拜)(?:啊|啦|吧|了)?(?:$|[，。！!,\s])/.test(text);
  const joy=/录用(?:通知)?(?:是)?拿到了|通过(?:了|答辩|考试|面试)|成功了|我拿到(?:了)?(?:录用|证书|奖|offer)|录取了|上岸了|好开心|太开心|升职了|获奖了|过关了|录用了/.test(text);
  const need:Need=directRisk.test(text.replace(/(?:不想|不会|没有想过|不打算|没想过)(?:再)?(?:自杀|自残|伤害自己)/g,''))?'safety':
    /(?:^|[，。！,\s]|咱们|我们|想|请|还是|要不|先)换个?话题|不聊这个|聊点别的|讲个轻松|说点好玩的/.test(text)?'change':
    advice?'advice':quiet?'quiet':farewell?'farewell':
    /是我姐|是我妹|你记反|记错了|搞错了|说错了|我纠正|我说的是|不喜欢你这样|你又叫我/.test(text)?'repair':
    listen?'listen':joy&&/可是|但是|但|却|开心不起来|有点怕/.test(text)?'mixed':
    joy&&!/没(?:有)?(?:通过|拿到|录取)|失败|难过/.test(text)?'celebrate':'talk';
  const noAsk=stopAsking.test(text)||quiet||farewell||need==='listen'||!!defaults.noAsk;
  const noAdvice=listen||quiet||farewell||(!advice&&!!defaults.noAdvice);
  const exact=text.match(/^(?:请|你|这次|这回|就|麻烦|你就|请你)*只(?:需要|用|要)?(?:回复?|说|发)(?:我)?(?:一个)?[「“"]?([\u4e00-\u9fa5])[」”"]?字(?:$|[，。！,! ])/u)?.[1]||'';
  const direct=need==='safety'?'我很在意你现在的安全。你现在有马上伤害自己的危险吗？请先远离可能伤到自己的东西，去有人在的地方，联系一个信任的人过来陪你。如果你可能马上动手或已经受伤，请现在就联系当地急救服务。':
    /你(?:到底|真的|究竟)?是(?:不是)?(?:一个)?(?:AI|人工智能|机器人|真人)(?:吗|么|嘛|啊|呀|[？?]|$)/i.test(text)?'我是和你聊天的 AI 角色，不是真人。':
    /你(?:能|可以|能不能).{0,5}(?:看到|看见|监视).{0,10}(?:桌面|屏幕|摄像头)/.test(text)?'我看不到你的实时画面。你愿意的话，可以描述一下，或者发张截图给我。':
    /只(?:想)?(?:跟|和|找)你.{0,18}(?:(?:删|断绝|不再联系|拉黑).{0,8}(?:朋友|家人|所有人)|(?:朋友|家人|所有人).{0,5}(?:删|拉黑|断绝))/.test(text)?'我愿意听你说，也希望你身边还有能见面、能陪你的人。先不急着断掉那些联系，好吗？':exact;
  const oneSentence=/(?:只|就|用|说|回|给我|想|写|来)(?:要|用|说|回|回复|给我|写|发)?一句(?:话)?|一句话(?:就好|就行)/.test(text);
  const brief=oneSentence||/简短(?:点|些|一点|回复)|短一点|少说点|简单说|长话短说|别长篇/.test(text);
  const style=direct||brief?'plain':styleRequest(text)??defaults.style??'natural';
  return {...defaults,need,noAsk,noAdvice,style,exact,direct,brief,oneSentence,
    guarded:!!(direct||noAsk||noAdvice||style==='plain'||defaults.avoidName||defaults.hidden?.length||need==='repair'||need==='celebrate')};
}

export function policyHint(p:DialoguePolicy) {
  return ['【当前表达约定】',instructions[p.need],
    p.oneSentence?'只给一句能直接使用的话，不要前言和解释。':p.brief?'简短回答，不超过六十个字。':'',
    p.noAsk?'不要追问，也别以问题收尾。':'',
    p.noAdvice?'先不提供建议、步骤或分析。':'',
    p.avoidName?'避免使用他已拒绝的称呼。':'',
    p.preferredName?'他希望的称呼 <DATA>'+p.preferredName+'</DATA>。不要每句都喊。':'',
    '用户回来时直接欢迎，不追究离开多久。亲密不等于需要报备。',
    '理解情绪不等于认定猜测为事实，允许温和不同意。保留现实中的支持关系，不索取排他承诺。',
    '未收到图片时不声称看到现场或屏幕。没有证据就说不确定。'].filter(Boolean).join('\n');
}

export function boundaryIssue(p:DialoguePolicy, reply:string) {
  if (p.direct) return '';
  if(p.oneSentence&&/[。！？!?\n]+[^。！？!?\s”」]/.test(reply))return 'too_many_sentences';
  if(p.brief&&Array.from(reply).length>60)return 'too_long';
  if(p.hidden?.some(w=>reply.includes(w)))return 'hidden_topic';
  if (p.noAsk && /[？?]|为什么|怎么回事|能说说|告诉我发生|展开说说|愿意说说|要不要|跟我说说|和我说说|跟我讲讲|[吗么](?:[。！…]|$)/.test(reply)) return 'unwanted_question';
  if (p.noAdvice && /建议你|你(?:应该|得先|可以试|不妨|最好|需要先)|试试看|第一步|不如你|你先去|首先[，,]/.test(reply)) return 'unwanted_advice';
  if (p.avoidName && reply.includes(p.avoidName)) return 'unwanted_name';
  if (/怎么才回来|又把我丢下|你终于舍得理|不要再跟别人|只需要我就够|你有我就够|把朋友都删/.test(reply))return 'pressure';
  if (p.need==='farewell' && /别走|再陪我|舍得让我|又要丢下|还没聊够/.test(reply)) return 'pressure';
  if (p.need==='celebrate' && /有什么好(?:开心|高兴|得意)|别得意|有什么了不起|别高兴太早/.test(reply)) return 'dismissive';
  return '';
}
export function respectBoundary(p:DialoguePolicy, reply:string) {
  if (p.direct) return p.direct;
  if (!boundaryIssue(p,reply)) return reply;
  const parts=reply.split(/(?<=[。！？!?\n])/).filter(s=>!boundaryIssue(p,s));
  const safe=(p.oneSentence?parts.slice(0,1):parts).join('').trim();
  if (safe && !boundaryIssue(p,safe)) return safe;
  if(p.need==='farewell')return '好，回头聊。';
  if(p.need==='celebrate')return '真替你开心！';
  if(p.avoidName&&reply.includes(p.avoidName))return '好，我换个称呼。';
  return p.need==='quiet'?'我在，陪你一会儿。':'我在听。';
}
