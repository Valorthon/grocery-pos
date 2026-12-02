<template>
    <PageFrame>
        <!-- Moved here unchanged from Inventory (#581); the dashboard's
             expiring tile (`?expiring=true`) focuses its heading. -->
        <InventoryBatches :focus-on-load="route?.query.expiring === 'true'" />
    </PageFrame>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router';
import PageFrame from '@/components/ui/PageFrame.vue';
import InventoryBatches from '@/components/User/Inventory/InventoryBatches.vue';

const route = useRoute();
</script>
