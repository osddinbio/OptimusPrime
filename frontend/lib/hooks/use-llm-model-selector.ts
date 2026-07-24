'use client';

import React from 'react';
import { toast } from 'sonner';
import { LLM_MODELS } from '@/lib/data';
import { llmApiBaseURL } from '@/lib/utils';

const API_KEY_STORAGE_PREFIX = 'tbep:llm-api-key:';

export type LlmModelOption = {
  key?: string;
  id: string;
  provider: string;
  name: string;
  label?: string;
  chef: string;
  chefSlug: string;
  providers: string[];
  contextWindow: string;
  maxTokens: string;
  isPremium: boolean;
  requiresApiKey: boolean;
};

type ModelCatalogResponse = {
  defaultModel?: string;
  models?: LlmModelOption[];
};

function readStoredApiKey(provider: string): string {
  if (typeof window === 'undefined') return '';
  return window.localStorage.getItem(`${API_KEY_STORAGE_PREFIX}${provider}`) ?? '';
}

function writeStoredApiKey(provider: string, apiKey: string) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(`${API_KEY_STORAGE_PREFIX}${provider}`, apiKey);
}

function removeStoredApiKey(provider: string) {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(`${API_KEY_STORAGE_PREFIX}${provider}`);
}

const FALLBACK_MODELS: LlmModelOption[] = LLM_MODELS.map((entry) => ({
  ...entry,
  provider: entry.chefSlug,
  label: entry.name,
  providers: [...entry.providers],
}));

export function useLlmModelSelector() {
  const [availableModels, setAvailableModels] = React.useState<LlmModelOption[]>(FALLBACK_MODELS);
  const [defaultModel, setDefaultModel] = React.useState<string>(FALLBACK_MODELS[0]?.id ?? '');
  const [model, setModel] = React.useState<string>(FALLBACK_MODELS[0]?.id ?? '');
  const [modelSelectorOpen, setModelSelectorOpen] = React.useState(false);
  const [apiDialogOpen, setApiDialogOpen] = React.useState(false);
  const [apiKeys, setApiKeys] = React.useState<Record<string, string>>({});
  const [pendingModelId, setPendingModelId] = React.useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = React.useState('');

  React.useEffect(() => {
    const providers = new Set(FALLBACK_MODELS.map((entry) => entry.chefSlug));
    availableModels.forEach((entry) => providers.add(entry.chefSlug));

    const loaded: Record<string, string> = {};
    providers.forEach((provider) => {
      const stored = readStoredApiKey(provider);
      if (stored) {
        loaded[provider] = stored;
      }
    });
    setApiKeys((current) => ({ ...loaded, ...current }));
  }, [availableModels]);

  React.useEffect(() => {
    let isCancelled = false;

    const loadModels = async () => {
      try {
        const response = await fetch(`${llmApiBaseURL()}/models`, { cache: 'no-store' });
        if (!response.ok) {
          throw new Error(`Failed to load models (${response.status})`);
        }

        const payload = (await response.json()) as ModelCatalogResponse;
        if (isCancelled || !payload.models?.length) {
          return;
        }

        const nextModels = payload.models;
        setAvailableModels(nextModels);
        setDefaultModel(payload.defaultModel && nextModels.some((entry) => entry.id === payload.defaultModel)
          ? payload.defaultModel
          : nextModels[0].id);
        setModel((currentModel) => {
          if (nextModels.some((entry) => entry.id === currentModel)) {
            return currentModel;
          }
          if (payload.defaultModel && nextModels.some((entry) => entry.id === payload.defaultModel)) {
            return payload.defaultModel;
          }
          return nextModels[0].id;
        });
      } catch {
        if (isCancelled) {
          return;
        }
        setAvailableModels(FALLBACK_MODELS);
        setDefaultModel(FALLBACK_MODELS[0]?.id ?? '');
      }
    };

    void loadModels();

    return () => {
      isCancelled = true;
    };
  }, []);

  const selectedModelData = React.useMemo(
    () => availableModels.find((entry) => entry.id === model) ?? availableModels[0] ?? FALLBACK_MODELS[0],
    [availableModels, model],
  );
  const pendingModelData = React.useMemo(
    () => availableModels.find((entry) => entry.id === pendingModelId) ?? null,
    [availableModels, pendingModelId],
  );

  const openApiKeyDialog = React.useCallback((modelId: string) => {
    const target = availableModels.find((entry) => entry.id === modelId);
    if (!target) {
      return;
    }

    setPendingModelId(modelId);
    setApiKeyInput(apiKeys[target.chefSlug] ?? '');
    setModelSelectorOpen(false);
    setApiDialogOpen(true);
  }, [apiKeys, availableModels]);

  const selectModel = React.useCallback((modelId: string) => {
    const target = availableModels.find((entry) => entry.id === modelId);
    if (!target) {
      return;
    }
    if (target.requiresApiKey && !apiKeys[target.chefSlug]) {
      openApiKeyDialog(modelId);
      return;
    }
    setModel(modelId);
    setModelSelectorOpen(false);
  }, [apiKeys, availableModels, openApiKeyDialog]);

  const handleSaveApiKey = React.useCallback(() => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      toast.error('API key required', {
        description: `Enter a valid ${pendingModelData?.chef ?? ''} API key to use this model.`,
      });
      return;
    }

    const provider = pendingModelData?.chefSlug;
    if (!provider) {
      return;
    }

    writeStoredApiKey(provider, trimmed);
    setApiKeys((current) => ({ ...current, [provider]: trimmed }));
    if (pendingModelId) {
      setModel(pendingModelId);
    }
    setApiDialogOpen(false);
    setPendingModelId(null);
    toast.success('API key saved', { description: 'Your key is stored only in this browser.' });
  }, [apiKeyInput, pendingModelData, pendingModelId]);

  const handleApiDialogOpenChange = React.useCallback((open: boolean) => {
    setApiDialogOpen(open);
    if (!open) {
      setPendingModelId(null);
    }
  }, []);

  const handleDeleteApiKey = React.useCallback(() => {
    const provider = pendingModelData?.chefSlug;
    if (!provider) {
      return;
    }

    removeStoredApiKey(provider);
    setApiKeys((current) => {
      const next = { ...current };
      delete next[provider];
      return next;
    });
    setApiKeyInput('');
    setModel((currentModel) => {
      const currentModelData = availableModels.find((entry) => entry.id === currentModel);
      return currentModelData?.chefSlug === provider ? defaultModel : currentModel;
    });
    setApiDialogOpen(false);
    setPendingModelId(null);
    toast.success('API key removed');
  }, [availableModels, defaultModel, pendingModelData]);

  return {
    apiDialogOpen,
    apiKeyInput,
    apiKeys,
    availableModels,
    defaultModel,
    handleApiDialogOpenChange,
    handleDeleteApiKey,
    handleSaveApiKey,
    model,
    modelSelectorOpen,
    openApiKeyDialog,
    pendingModelData,
    selectedModelData,
    selectModel,
    setApiKeyInput,
    setModel,
    setModelSelectorOpen,
  };
}
