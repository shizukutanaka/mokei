import type { SceneStore } from '../core/scene';
import type { Language, TranslationKey } from './i18n';
import { translate } from './i18n';

interface OutlinerProps {
  store: SceneStore;
  language: Language;
}

const kindKeys: Record<string, TranslationKey | null> = {
  box: 'box',
  sphere: 'sphere',
  cylinder: 'cylinder',
  cone: 'cone',
  torus: 'torus',
  plane: 'plane',
  mesh: null
};

export function Outliner({ store, language }: OutlinerProps) {
  const t = (key: TranslationKey) => translate(language, key);
  return (
    <section className="panel outliner" aria-label={t('objects')}>
      <div className="panelHeader">
        <h2>{t('objects')}</h2>
        <span>{store.scene.objects.length}</span>
      </div>
      {store.scene.objects.length === 0 ? <p className="muted">{t('emptyScene')}</p> : null}
      <div className="objectList" role="listbox" aria-label={t('objects')}>
        {store.scene.objects.map((object) => (
          <button
            key={object.id}
            className={`objectRow ${object.id === store.selectedId ? 'selected' : ''}`}
            onClick={() => store.select(object.id)}
            role="option"
            aria-selected={object.id === store.selectedId}
          >
            <span className="swatch" style={{ backgroundColor: object.color }} />
            <span className="objectName">{object.name}</span>
            <span className="objectKind">{kindKeys[object.kind] ? t(kindKeys[object.kind]!) : 'Mesh'}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
