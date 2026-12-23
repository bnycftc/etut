import { useRef, useState } from 'react';
import { View } from 'react-native';

import { MAX_SESSION_QUESTIONS, parseQuestionCount } from '../domain/questions';
import { tr } from '../strings';
import { Button, Field, Label, ResponsiveRow } from './components';
import { space, usePalette } from './theme';

/**
 * "Kaç soru çözdün? (isteğe bağlı)" after Bitir: one small number field with its own Kaydet.
 * Skipping it is the default; nothing waits for it. A valid count is saved as it is typed (Kaydet only
 * confirms it). Empty or 0 clears a saved count.
 */
export function QuestionCount({ onSave, testID }: { onSave: (questions: number | null) => void; testID: string }) {
  const c = usePalette();
  const [text, setText] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // Each tap on Kaydet reads its result out again, also when it is the same message; 0 = typing, silent.
  const [attempt, setAttempt] = useState(0);
  const hasSaved = useRef(false);

  const store = (questions: number | null) => {
    hasSaved.current = questions !== null;
    onSave(questions);
  };

  const change = (value: string) => {
    setText(value);
    setAttempt(0);
    const parsed = parseQuestionCount(value);
    // Too large: say so, and do not leave its first digits ("500" of "5000") as the count.
    setMessage(parsed.ok ? null : { text: tr.questions.invalid(MAX_SESSION_QUESTIONS), error: true });
    const next = parsed.ok ? parsed.value : null;
    if (next !== null || hasSaved.current) store(next);
  };

  const save = () => {
    setAttempt((n) => n + 1);
    const parsed = parseQuestionCount(text);
    if (!parsed.ok) {
      setMessage({ text: tr.questions.invalid(MAX_SESSION_QUESTIONS), error: true });
      return;
    }
    store(parsed.value);
    setMessage({ text: parsed.value === null ? tr.questions.cleared : tr.questions.saved(parsed.value), error: false });
  };

  return (
    <View style={{ gap: space.xs }}>
      <ResponsiveRow>
        <Field
          testID={`${testID}-input`}
          label={tr.questions.finishLabel}
          value={text}
          onChange={change}
          maxLength={4}
          placeholder={tr.questions.placeholder}
        />
        <View style={{ justifyContent: 'flex-end' }}>
          <Button compact testID={`${testID}-save`} kind="secondary" title={tr.questions.save} onPress={save} />
        </View>
      </ResponsiveRow>
      {message !== null ? (
        <Label
          variant="small"
          testID={`${testID}-message`}
          live={attempt > 0 ? attempt : false}
          style={message.error ? { color: c.danger } : { color: c.success }}>
          {message.text}
        </Label>
      ) : null}
    </View>
  );
}
