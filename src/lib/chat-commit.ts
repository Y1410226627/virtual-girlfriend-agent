import { nowIso } from './utils';
import { cId } from './companion-context';
import { dbRun, cGet, cRun, tx } from './db';
import {
  commitTurn, deleteMessageById, deleteProactiveMessagesByMessageId, getLastMessage,
  saveAssistantMessage, type PreparedTurn,
} from './engine';
import {
  beginGeneration, cancelTurn, completeGeneration, createTurn, failGeneration,
  generationByAssistantMessageId, getTurnByUserMessageId, supersedeGeneration,
} from './turn';
import { recordOperation, rollbackOperationsForGeneration } from './turnOps';

// 调用模型期间旧版本仍是有效回复。只有替换成功后，后台分析才应放弃旧任务。
export function commitChatReply(prepared: PreparedTurn, text: string, replaceId: number | null, meta?: unknown) {
  return tx(() => {
    const user = prepared.userMessageId;
    if (!user || !cGet("SELECT id FROM messages WHERE companion_id = ? AND id = ? AND role = 'user'", user)) {
      throw new Error('原消息已移除，请刷新对话');
    }
    let { turnId, generationId } = prepared;
    if (replaceId !== null) {
      if (getLastMessage()?.id !== replaceId) throw new Error('对话已更新，请重新选择要生成的回复');
      const turn = getTurnByUserMessageId(user) ?? createTurn(user);
      const previous = generationByAssistantMessageId(replaceId);
      turnId = turn.id;
      generationId = beginGeneration(turnId).id;
      if (previous) {
        supersedeGeneration(previous.id);
        rollbackOperationsForGeneration(previous.id);
      }
      // 未消费的信号也属于旧版本，否则连续重答会触发人格或依恋变化。
      cRun('DELETE FROM personality_signals WHERE companion_id = ? AND message_id = ?', replaceId);
      cRun('DELETE FROM attachment_signals WHERE companion_id = ? AND message_id = ?', replaceId);
      deleteMessageById(replaceId);
      deleteProactiveMessagesByMessageId(replaceId);
    }
    const recall=prepared.recall;
    // 只能观测到原句引用。意译或用户自己刚说过的内容都不增加计数。
    const matches=recall?.selected.filter(m=>m.content.length>=6 && text.includes(m.content) &&
      !prepared.humanize.userMessage?.includes(m.content))??[];
    const counts=recall?{candidates:recall.candidates,selected:recall.selected.length,quoted:matches.length}:null;
    const details=counts&&counts.candidates&&(!meta||typeof meta==='object')?{...(meta||{}),recall:counts}:meta;
    const assistantId = saveAssistantMessage(text, { meta:details });
    for(const match of matches) {
      const prev=cGet<{last_accessed_at:string|null}>("SELECT last_accessed_at FROM memories WHERE companion_id=? AND id=? AND status='active' AND content=?",match.id,match.content);
      if(!prev)continue;
      const time=nowIso();
      if(!recordOperation({turnId,generationId,operationType:'memory.quote',targetTable:'memories',targetId:match.id,before:prev,after:{time}}))continue;
      dbRun('UPDATE memories SET access_count=access_count+1,last_accessed_at=? WHERE companion_id=? AND id=?',time,cId(),match.id);
    }
    if (replaceId === null) commitTurn(prepared);
    if (!generationId || !completeGeneration(generationId, assistantId)) throw new Error('回合已变化，请刷新对话');
    return { assistantId, turnId, generationId };
  });
}

export function abandonChatTurn(prepared: PreparedTurn) {
  tx(() => {
    if (prepared.userMessageId) deleteMessageById(prepared.userMessageId);
    if (prepared.turnId) cancelTurn(prepared.turnId);
    if (prepared.generationId) failGeneration(prepared.generationId);
  });
}
