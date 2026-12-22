import { MODEL_TYPE_PATHS, type ModelType } from '@shared/modelTypes';

export function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function sampleRequest(type: ModelType, name: string, input: string) {
  const url = shellQuote(window.location.origin + MODEL_TYPE_PATHS[type]);
  const curl = `curl --fail-with-body ${url} -H "Authorization: Bearer $NONBIRI_KEY"`;
  if (
    type === 'audio_transcriptions' ||
    type === 'audio_translations' ||
    type === 'images_edits' ||
    type === 'images_variations'
  ) {
    const file = type.startsWith('audio_') ? 'file=@audio.mp3' : 'image=@image.png';
    return {
      curl: `${curl} --form-string ${shellQuote('model=' + name)} -F ${shellQuote(file)}${type === 'images_edits' ? ' --form-string ' + shellQuote('prompt=' + input) : ''}`,
    };
  }
  const body: Record<string, unknown> = { model: name };
  switch (type) {
    case 'chat_completions':
      body.messages = [{ role: 'user', content: input }];
      break;
    case 'images_generations':
    case 'completions':
      body.prompt = input;
      break;
    case 'responses_compact':
      body.input = [{ role: 'user', content: input }];
      break;
    case 'decisions':
      body.input = input;
      body.questions = [{ type: 'predicate', instructions: input }];
      break;
    case 'systemone':
      body.state = 'question';
      body.questions = { q: { type: 'noul' } };
      break;
    case 'rerank':
      body.query = input;
      body.documents = [input];
      break;
    case 'audio_speech':
      body.input = input;
      body.voice = 'alloy';
      break;
    default:
      body.input = input;
  }
  return {
    body,
    curl: `${curl} -H 'Content-Type: application/json' --data-binary ${shellQuote(JSON.stringify(body))}${type === 'audio_speech' ? ' --output speech.mp3' : ''}`,
  };
}
