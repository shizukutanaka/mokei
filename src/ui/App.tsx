import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExportFormat, SceneData } from '../core/types';
import { sampleScene, SceneStore } from '../core/scene';
import { parseProject, serializeProject } from '../core/project';
import { exportScene, extensionOf, importFile } from '../core/exchange';
import type { Language, TranslationKey } from './i18n';
import { availableLanguages, fallbackLanguage, translate } from './i18n';
import { Toolbar } from './Toolbar';
import { Outliner } from './Outliner';
import { PropertiesPanel } from './PropertiesPanel';
import { Viewport, type TransformMode } from './Viewport';

const autosaveKey = 'mokei.autosave.v1';
const languageKey = 'mokei.language.v1';

function initialStore(): SceneStore {
  try {
    const saved = localStorage.getItem(autosaveKey);
    if (saved) {
      const parsed = parseProject(saved);
      if (parsed.ok && parsed.value.objects.length > 0) return new SceneStore(parsed.value);
    }
  } catch {
    // Corrupt local storage must never prevent startup.
  }
  return new SceneStore(sampleScene());
}

function download(fileName: string, data: ArrayBuffer | string, mimeType: string): void {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function App() {
  const storeRef = useRef<SceneStore | null>(null);
  if (!storeRef.current) storeRef.current = initialStore();
  const store = storeRef.current;
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<TransformMode>('translate');
  const [language, setLanguageState] = useState<Language>(() => {
    const saved = localStorage.getItem(languageKey);
    if (saved && availableLanguages.includes(saved)) return saved;
    const preferred = navigator.language.toLowerCase().split('-')[0];
    return availableLanguages.includes(preferred) ? preferred : fallbackLanguage;
  });
  const [status, setStatus] = useState(() => translate(language, 'statusReady'));
  const [busy, setBusy] = useState(false);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);
  const t = useCallback((key: TranslationKey) => translate(language, key), [language]);

  useEffect(() => {
    const unsubscribe = store.subscribe(() => setRevision((value) => value + 1));
    return unsubscribe;
  }, [store]);

  useEffect(() => {
    (window as unknown as { __mokei?: unknown }).__mokei = {
      addPrimitive: (kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'torus' | 'plane') => store.addPrimitive(kind),
      updateObject: (id: string, patch: Record<string, unknown>) => store.updateObject(id, patch),
      replaceScene: (scene: SceneData) => store.replaceScene(scene),
      getScene: () => store.scene,
      exportScene: (format: ExportFormat) => exportScene(store.scene, format),
      importFile: (format: ExportFormat, data: ArrayBuffer | string) => importFile(format, data),
      undo: () => store.undo(),
      redo: () => store.redo()
    };
    return () => {
      delete (window as unknown as { __mokei?: unknown }).__mokei;
    };
  }, [store]);

  useEffect(() => {
    let timer = 0;
    const unsubscribe = store.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        try {
          localStorage.setItem(autosaveKey, serializeProject(store.scene));
          setStatus(translate(language, 'statusSaved'));
        } catch {
          // Autosave is best-effort; explicit project save remains available.
        }
      }, 250);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [store, language]);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) store.redo();
        else store.undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        store.redo();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        store.deleteSelected();
      } else if (event.key.toLowerCase() === 'w') setMode('translate');
      else if (event.key.toLowerCase() === 'e') setMode('rotate');
      else if (event.key.toLowerCase() === 'r') setMode('scale');
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [store]);

  const setLanguage = (next: Language) => {
    setLanguageState(next);
    localStorage.setItem(languageKey, next);
    setStatus(translate(next, 'statusReady'));
  };

  const openProjectFile = async (file: File) => {
    const parsed = parseProject(await file.text());
    if (!parsed.ok) {
      setStatus(`${t('importFailed')}: ${parsed.error}`);
      return;
    }
    store.replaceScene(parsed.value);
    setStatus(t('statusLoaded'));
  };

  const openModelFile = async (file: File) => {
    const format = extensionOf(file.name);
    if (!format) {
      setStatus(t('unsupportedFile'));
      return;
    }
    setBusy(true);
    try {
      const data = format === 'obj' ? await file.text() : await file.arrayBuffer();
      const parsed = await importFile(format, data);
      if (!parsed.ok) {
        setStatus(`${t('importFailed')}: ${parsed.error}`);
        return;
      }
      store.replaceScene(parsed.value);
      setStatus(t('statusLoaded'));
    } finally {
      setBusy(false);
    }
  };

  const saveProject = () => {
    download('mokei-project.json', serializeProject(store.scene), 'application/json');
    setStatus(t('statusSaved'));
  };

  const doExport = async (format: ExportFormat) => {
    setBusy(true);
    try {
      const exported = await exportScene(store.scene, format);
      download(exported.fileName, exported.data, exported.mimeType);
      setStatus(t('statusExported'));
    } catch (cause) {
      setStatus(`${t('exportFailed')}: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="appShell">
      <Toolbar
        store={store}
        language={language}
        mode={mode}
        setMode={setMode}
        onOpenProject={() => projectInputRef.current?.click()}
        onImportModel={() => modelInputRef.current?.click()}
        onSaveProject={saveProject}
        onExport={doExport}
        setLanguage={setLanguage}
      />
      <main className="workspace">
        <aside className="sidebar">
          <Outliner store={store} language={language} />
          <PropertiesPanel store={store} language={language} />
        </aside>
        <section className="viewportSection">
          <Viewport store={store} revision={revision} mode={mode} onSelect={(id) => store.select(id)} />
          <div className="hintBar">
            <span>{t('successHint')}</span>
            <span>{t('objectCount')}: {store.scene.objects.length}</span>
          </div>
        </section>
      </main>
      <footer className="statusBar" role="status" aria-live="polite">
        <span className={busy ? 'busyDot' : 'readyDot'} />
        <span>{status}</span>
      </footer>
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,.mokei,application/json"
        hidden
        data-testid="open-project-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void openProjectFile(file);
          event.target.value = '';
        }}
      />
      <input
        ref={modelInputRef}
        type="file"
        accept=".glb,.obj,.stl,model/gltf-binary,text/plain,model/stl"
        hidden
        data-testid="open-model-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void openModelFile(file);
          event.target.value = '';
        }}
      />
    </div>
  );
}
