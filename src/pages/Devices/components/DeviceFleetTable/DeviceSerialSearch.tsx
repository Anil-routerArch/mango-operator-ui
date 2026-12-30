import { useEffect, useMemo, useState } from 'react';
import { Combobox, Portal, Text, createListCollection } from '@chakra-ui/react';
import { axiosProv } from '@/api/client';
import { handleDirectResourceDenial, isForbidden, subscribeToResourceDenials } from '@/api/queryClient';
import { getApiErrorMessage } from '@/api/errors';
import { themeColors } from '@/theme';

const serialInputPattern = /^\*?[0-9a-f]{0,30}$/i;
const minimumCharacters = 2;
const suggestionLimit = 50;

interface SearchResult {
  serialNumbers: string[];
  error?: string;
}

export const DeviceSerialSearch = ({ onSelect }: { onSelect: (serial: string) => void }) => {
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const canSearch = search.replace(/^\*/, '').length >= minimumCharacters;

  useEffect(() => {
    if (!canSearch) return;

    const controller = new AbortController();
    const unsubscribe = subscribeToResourceDenials(() => {
      controller.abort();
      setResult({ serialNumbers: [], error: 'Search results cleared after an access denial.' });
    });
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await axiosProv.get<{ serialNumbers: string[] }>('serialNumberSearch', {
          params: { search },
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setResult({ serialNumbers: data.serialNumbers ?? [] });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          if (isForbidden(error)) handleDirectResourceDenial();
          setResult({ serialNumbers: [], error: getApiErrorMessage(error, 'Could not search device serial numbers.') });
        }
      }
    }, 300);

    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canSearch, search]);

  const collection = useMemo(
    () => createListCollection({ items: result?.serialNumbers ?? [] }),
    [result],
  );

  return (
    <Combobox.Root
      collection={collection}
      inputValue={search}
      value={[]}
      openOnClick
      onInputValueChange={({ inputValue, reason }) => {
        if (reason !== 'input-change' || inputValue === search || !serialInputPattern.test(inputValue)) return;
        setResult(null);
        setSearch(inputValue);
      }}
      onValueChange={({ value: [serial] }) => {
        if (!serial) return;
        setSearch('');
        setResult(null);
        onSelect(serial);
      }}
      size="sm"
      flex="1"
      minW="240px"
    >
      <Combobox.Control>
        <Combobox.Input
          aria-label="Search device serial numbers"
          placeholder="Search serial number"
          borderColor={themeColors.input.border}
          borderRadius="6px"
          bg={themeColors.panel.bg}
        />
        <Combobox.IndicatorGroup>
          <Combobox.Trigger aria-label="Show serial number suggestions" />
        </Combobox.IndicatorGroup>
      </Combobox.Control>
      <Portal>
        <Combobox.Positioner>
          <Combobox.Content maxH="280px">
            <Combobox.Empty role="status">
              {!canSearch ? 'Enter at least two characters.' : result === null ? 'Searching…' :
                result.error ?? 'No matching serial numbers.'}
            </Combobox.Empty>
            {collection.items.map((serial) => (
              <Combobox.Item key={serial} item={serial}>
                <Combobox.ItemText>{serial}</Combobox.ItemText>
              </Combobox.Item>
            ))}
            {collection.items.length >= suggestionLimit && (
              <Text px={3} py={2} fontSize="xs" color={themeColors.text.muted}>
                Showing up to 50 matches. Type more characters to narrow the search.
              </Text>
            )}
          </Combobox.Content>
        </Combobox.Positioner>
      </Portal>
    </Combobox.Root>
  );
};
