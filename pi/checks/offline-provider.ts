// In-memory Pi 1.5 provider used only by offline-rpc.mjs. Never sends an HTTP request.
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'

export default function register(pi: any) {
  if (process.env.PI_OFFLINE !== '1' || process.env.PI_QA_FIXTURE !== 'local-integration') {
    throw Error('Run this provider through the isolated offline-rpc.mjs check.')
  }
  pi.registerProvider('qa-local-fixture', {
    baseUrl: 'http://127.0.0.1:1',
    api: 'qa-local-in-memory',
    // Pi 1.5 requires a nonempty field even for streamSimple. This constant is
    // neither a credential nor read by the in-memory implementation.
    apiKey: 'offline-fixture-placeholder',
    models: [{
      type: 'chat', id: 'fixture-vision', name: 'Pi QA offline fixture', reasoning: false,
      input: ['text', 'image'], contextWindow: 128000, maxTokens: 1024,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    streamSimple(model: any, context: any) {
      const stream = createAssistantMessageEventStream()
      const output: any = {
        api: model.api, provider: model.provider, model: model.id, role: 'assistant',
        usage: { input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0,
          cost:{ input:0, output:0, cacheRead:0, cacheWrite:0, total:0 } },
        content: [], timestamp:Date.now(), stopReason:'pending'
      }
      const last = context.messages.filter((m:any) => ['user','toolResult'].includes(m.role)).at(-1)
      const blocks = Array.isArray(last?.content) ? last.content : [{ type:'text', text:last?.content }]
      const text = blocks.filter((b:any) => b.type === 'text').map((b:any) => b.text).join(' ')
      const image = blocks.find((b:any) => b.type === 'image')
      let answer = 'FIXTURE_ERROR'
      stream.push({type:'start',partial:output})
      const result = last?.role === 'toolResult' && last.toolName === 'qa_auto' && !last.isError ? JSON.parse(text) : null
      const candidate = result?.candidates?.find((c:any)=>c.expanded===false)
      if ((last?.role === 'user' && text === 'OFFLINE_SCAN' && !image) || candidate) {
        const call = { type:'toolCall', name:'qa_auto', id:candidate?'qa_explore_2':'qa_scan_demo_1',
          arguments:candidate?{action:'explore',ref:'demo',prefer:[candidate.key],maxCases:3}:{action:'scan',ref:'demo'} }
        output.content.push(call)
        stream.push({type:'toolcall_start',contentIndex:0,partial:output})
        stream.push({type:'toolcall_end',contentIndex:0,toolCall:call,partial:output})
        output.stopReason = 'toolUse'
      } else {
        if (last?.role === 'toolResult' && last.toolName === 'qa_auto' && !last.isError) {
          if (result.status === 'PASS' && result.checks) answer = 'REPLAYED ' + result.counts.PASS
        }
        if (last?.role === 'user' && image?.mimeType === 'image/png' && text.includes('截图')) {
          const bytes = Buffer.from(image.data, 'base64')
          if (bytes.length > 1000 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString('ascii',12,16) === 'IHDR')
            answer = 'PNG_RECEIVED ' + bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20) + ' ' + bytes.length
        }
        output.content.push({type:'text',text:answer})
        stream.push({type:'text_start', contentIndex:0, partial:output})
        stream.push({type:'text_delta', contentIndex:0, delta:answer, partial:output})
        stream.push({type:'text_end', contentIndex:0, content:answer, partial:output})
        output.stopReason = 'stop'
      }
      stream.push({type:'done', reason:output.stopReason, message:output})
      stream.end()
      return stream
    }
  })
}
