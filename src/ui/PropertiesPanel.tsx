import type { ChangeEvent } from 'react';
import type { ModelObject, Vec3 } from '../core/types';
import type { SceneStore } from '../core/scene';
import type { Language, TranslationKey } from './i18n';
import { translate } from './i18n';

interface PropertiesPanelProps {
  store: SceneStore;
  language: Language;
}

const degrees = 180 / Math.PI;

function numberOr(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function VectorEditor({
  label,
  value,
  step,
  isRotation,
  onChange
}: {
  label: string;
  value: Vec3;
  step: number;
  isRotation?: boolean;
  onChange: (value: Vec3) => void;
}) {
  const axes: Array<keyof Vec3> = ['x', 'y', 'z'];
  const convertOut = (input: number) => (isRotation ? input * degrees : input);
  const convertIn = (input: number) => (isRotation ? input / degrees : input);
  return (
    <div className="vectorEditor">
      <span>{label}</span>
      <div className="vectorInputs">
        {axes.map((axis) => (
          <label key={axis}>
            <em>{axis.toUpperCase()}</em>
            <input
              type="number"
              step={step}
              value={Number(convertOut(value[axis]).toFixed(4))}
              onChange={(event) => onChange({ ...value, [axis]: convertIn(numberOr(event.target.value, convertOut(value[axis]))) })}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

export function PropertiesPanel({ store, language }: PropertiesPanelProps) {
  const t = (key: TranslationKey) => translate(language, key);
  const object = store.selected;
  const update = (patch: Partial<Omit<ModelObject, 'id'>>) => {
    if (object) store.updateObject(object.id, patch);
  };
  const updateName = (event: ChangeEvent<HTMLInputElement>) => update({ name: event.target.value });

  return (
    <section className="panel properties" aria-label={t('properties')}>
      <div className="panelHeader"><h2>{t('properties')}</h2></div>
      {!object ? <p className="muted">{t('emptySelection')}</p> : (
        <div className="propertiesBody">
          <label className="field">
            <span>{t('name')}</span>
            <input value={object.name} onChange={updateName} maxLength={120} />
          </label>
          <label className="field colorField">
            <span>{t('color')}</span>
            <input type="color" value={object.color} onChange={(event) => update({ color: event.target.value })} />
          </label>
          <VectorEditor label={t('position')} value={object.position} step={0.1} onChange={(position) => update({ position })} />
          <VectorEditor label={t('rotation')} value={object.rotation} step={1} isRotation onChange={(rotation) => update({ rotation })} />
          <VectorEditor label={t('scale')} value={object.scale} step={0.1} onChange={(scale) => update({ scale })} />
          <div className="buttonRow">
            <button onClick={() => store.duplicateSelected()}>{t('duplicate')}</button>
            <button className="danger" onClick={() => store.deleteSelected()}>{t('delete')}</button>
          </div>
        </div>
      )}
    </section>
  );
}
