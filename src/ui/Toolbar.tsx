import type { PrimitiveKind } from '../core/types';
import type { SceneStore } from '../core/scene';
import type { Language, TranslationKey } from './i18n';
import { availableLanguages, dictionaries, translate } from './i18n';
import type { TransformMode } from './Viewport';

interface ToolbarProps {
  store: SceneStore;
  language: Language;
  mode: TransformMode;
  setMode: (mode: TransformMode) => void;
  onOpenProject: () => void;
  onImportModel: () => void;
  onSaveProject: () => void;
  onExport: (format: 'glb' | 'obj' | 'stl') => void;
  setLanguage: (language: Language) => void;
}

const primitives: Array<[Exclude<PrimitiveKind, 'mesh'>, TranslationKey]> = [
  ['box', 'box'],
  ['sphere', 'sphere'],
  ['cylinder', 'cylinder'],
  ['cone', 'cone'],
  ['torus', 'torus'],
  ['plane', 'plane']
];

export function Toolbar(props: ToolbarProps) {
  const { store, language, mode, setMode, onOpenProject, onImportModel, onSaveProject, onExport, setLanguage } = props;
  const t = (key: TranslationKey) => translate(language, key);
  return (
    <header className="toolbar">
      <div className="brand">
        <strong>Mokei</strong>
        <span>{t('appTagline')}</span>
      </div>
      <div className="toolGroup" aria-label={t('addShape')}>
        <span>{t('addShape')}</span>
        {primitives.map(([kind, key]) => (
          <button key={kind} onClick={() => store.addPrimitive(kind)}>{t(key)}</button>
        ))}
      </div>
      <div className="toolGroup">
        <button disabled={!store.canUndo} onClick={() => store.undo()}>{t('undo')}</button>
        <button disabled={!store.canRedo} onClick={() => store.redo()}>{t('redo')}</button>
      </div>
      <div className="toolGroup segmented">
        <button className={mode === 'translate' ? 'active' : ''} onClick={() => setMode('translate')}>{t('translate')}</button>
        <button className={mode === 'rotate' ? 'active' : ''} onClick={() => setMode('rotate')}>{t('rotate')}</button>
        <button className={mode === 'scale' ? 'active' : ''} onClick={() => setMode('scale')}>{t('scaleMode')}</button>
      </div>
      <div className="toolGroup">
        <span>{t('file')}</span>
        <button onClick={onSaveProject}>{t('saveProject')}</button>
        <button onClick={onOpenProject}>{t('openProject')}</button>
        <button onClick={onImportModel}>{t('importModel')}</button>
      </div>
      <div className="toolGroup">
        <span>{t('export')}</span>
        <button onClick={() => onExport('glb')}>{t('exportGlb')}</button>
        <button onClick={() => onExport('obj')}>{t('exportObj')}</button>
        <button onClick={() => onExport('stl')}>{t('exportStl')}</button>
      </div>
      <label className="languagePicker">
        <span>{t('language')}</span>
        <select value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
          {availableLanguages.map((code) => (
            <option key={code} value={code}>{dictionaries[code].languageName}</option>
          ))}
        </select>
      </label>
    </header>
  );
}
