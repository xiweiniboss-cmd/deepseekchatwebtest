// A real tool request is delivered in SSE deltas before the tool runs.
export function toolTurn(name,args,id='call_1',tokens=0) {
  const call={index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}};
  const event={choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}],
    usage:{prompt_tokens:tokens,completion_tokens:0}};
  return new Response('data: '+JSON.stringify(event)+'\n\ndata: [DONE]\n\n');
}
export function firstToolTurn(url,opts) {
  if (!url.endsWith('/chat/completions')) return false;
  const request=JSON.parse(opts.body);
  return request.tools && request.messages.at(-1).role==='user';
}
