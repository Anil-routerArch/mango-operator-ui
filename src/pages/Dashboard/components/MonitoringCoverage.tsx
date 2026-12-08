import React from 'react';
import { Box, Flex, Progress, Text, VStack } from '@chakra-ui/react';
import { Icon } from '@/components/icons/Icon';
import { themeColors } from '@/theme';
import type { DashboardSummaryMetrics } from '@/api';

export const MonitoringCoverage: React.FC<{
  summary: DashboardSummaryMetrics;
  availability: { inventory: boolean; connectivity: boolean; sanity: boolean };
  asOf: string | null;
}> = ({ summary, availability: { inventory, connectivity, sanity }, asOf }) => {
  const coverage = inventory && connectivity ? summary.statusCoveragePercent : null;
  const sanityPercent = sanity ? (summary.sanityMeasuredDevices * 100) / summary.onlineDevices : null;
  return (
    <Box bg="#fff" border="1px solid" borderColor={themeColors.panel.border} borderRadius="10px" p={4} h="100%">
      <Flex align="center" gap={2}><Text fontSize="16px" fontWeight="700">Monitoring Coverage</Text><Icon name="info" size={15} /></Flex>
      <VStack align="stretch" gap={5} mt={5}>
        <Box>
          <Flex justify="space-between" align="end" mb={2}><Text fontSize="12px" fontWeight="600">Status measured</Text><Text fontSize="12px" fontWeight="700">{coverage == null ? '—' : `${coverage.toFixed(1)}%`}</Text></Flex>
          {coverage != null && <Progress.Root aria-label="Status measured" value={coverage} size="sm" colorPalette="green"><Progress.Track borderRadius="10px"><Progress.Range /></Progress.Track></Progress.Root>}
          <Flex justify="space-between" mt={2}>
            <Text fontSize="11px">{inventory || connectivity ? summary.statusMeasuredFor.toLocaleString() : '—'} of {inventory ? summary.totalDevices.toLocaleString() : '—'} devices measured</Text>
            {inventory && <Text fontSize="11px" color={themeColors.text.muted}>{summary.unknownDevices.toLocaleString()} unknown</Text>}
          </Flex>
        </Box>
        <Box>
          <Flex justify="space-between" align="end" mb={2}><Text fontSize="12px" fontWeight="600">Sanity measured</Text><Text fontSize="12px" fontWeight="700">{sanity ? summary.sanityMeasuredDevices.toLocaleString() : '—'}</Text></Flex>
          {sanityPercent != null && <Progress.Root aria-label="Sanity coverage" value={sanityPercent} size="sm" colorPalette="blue"><Progress.Track borderRadius="10px"><Progress.Range /></Progress.Track></Progress.Root>}
          <Flex justify="space-between" mt={2}><Text fontSize="11px">Sanity unavailable</Text><Text fontSize="11px">{sanity ? summary.sanityUnavailableDevices.toLocaleString() : '—'}</Text></Flex>
        </Box>
        <Flex borderTop="1px solid" borderColor={themeColors.panel.divider} pt={3} gap={2} align="center"><Icon name="clock" size={16} /><Text fontSize="11px">Source snapshot: {asOf ? new Date(asOf).toLocaleString() : 'Unavailable'}</Text></Flex>
      </VStack>
    </Box>
  );
};
