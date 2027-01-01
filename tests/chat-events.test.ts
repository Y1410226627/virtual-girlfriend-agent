import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readChatEvents} from '../src/components/chat/read-chat-events.ts';

const frame = (type:string, text = '') => 'data: '+JSON.stringify({type,text})+'\r\n\r\n';
function stream(s:string, fail = false) {
  const bytes = new TextEncoder().encode(s);
  let i=0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i<bytes.length) c.enqueue(bytes.slice(i,++i));
      else if(fail) c.error(new Error('network'));
      else c.close();
    }
  });
}

test('聊天流逐字节拆开中文和 CRLF，保留末尾没有空行的事件',async()=>{
  const events:string[]=[];
  await readChatEvents(stream(': heartbeat\n\n'+frame('delta','你')+frame('final','你好')+frame('done').trim()),
    e=>{events.push(e.type+':'+e.text);});
  assert.deepEqual(events,['delta:你','final:你好','done:']);
});

test('半个流不能当作成功，避免清空输入和附件',async()=>{
  const preview=frame('delta','未完成');
  await assert.rejects(readChatEvents(stream(preview+frame('done')),()=>{}),/未收到完整/);
  await assert.rejects(readChatEvents(stream(preview,true),()=>{}),/连接中断/);
});

test('收到已落库的 final 以后断开不要求重发',async()=>{
  let result='';
  await readChatEvents(stream(frame('final','收到啦'),true),event=>{result=event.text || '';});
  assert.equal(result,'收到啦');
});
