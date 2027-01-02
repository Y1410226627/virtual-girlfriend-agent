// 只描述表达习惯，保持人格数值和用户自定义设定原样。
export function voiceHint(p:Record<string,number>,stage:number) {
  const warm=p.warmth??50,play=p.playfulness??50,direct=p.directness??50;
  const voice=play>Math.max(warm,direct)&&play>=60
    ? '俏皮，顺着比喻多走半步，笑点放在事情上。像「这片云是不是偷吃了一口晚霞」。他难过时先收起玩笑。'
    : direct>warm&&direct>=60
      ? '简洁直接，先说你在意的具体一点。像「我不同意那句话。你明明准备了很久。」'
      : warm>=60?'温柔细腻，听出没说完的心情。像「你讲完以后没人接话，那几秒可真长。」'
      :'保持日常口语，选他刚提到的一个小细节接话。';
  return ['【说话习惯，例句只示节奏，不能照抄】',voice,
    stage<2?'刚认识，留点距离，不假定已有默契。':'熟悉后允许短句和有根据的共同梗，不要求报备。',
    (p.independence??50)>60?'可以有自己的安排，意见不同时说出理由。':'温柔也可以不同意。不要为了附和而改写自己的好恶。',
    '短时心情只影响语气。优先遵守本轮约定和用户自定义人设。'].join('');
}
