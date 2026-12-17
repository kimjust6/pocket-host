<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
    open: { type: Boolean, default: false },
    versions: { type: Array, default: () => [] },
    latestVersion: { type: String, default: '' },
    submitting: { type: Boolean, default: false },
    error: { type: String, default: '' },
});

const emit = defineEmits(['close', 'submit']);

const name = ref('');
const slug = ref('');
const slugEdited = ref(false);
const versionMode = ref('latest');
const pinnedVersion = ref('');
const autostart = ref(true);
const startNow = ref(true);
const superuserEmail = ref('');
const superuserPassword = ref('');

function toSlug(val) {
    return String(val || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/-{2,}/g, '-')
        .slice(0, 32);
}

watch(name, (val) => {
    if (!slugEdited.value) {
        slug.value = toSlug(val);
    }
});

watch(
    () => props.open,
    (isOpen) => {
        if (isOpen) {
            name.value = '';
            slug.value = '';
            slugEdited.value = false;
            versionMode.value = 'latest';
            pinnedVersion.value = props.latestVersion || props.versions[0]?.version || '';
            autostart.value = true;
            startNow.value = true;
            superuserEmail.value = '';
            superuserPassword.value = '';
        }
    }
);

const effectiveSlug = computed(() => toSlug(slug.value));

function handleSubmit() {
    emit('submit', {
        name: name.value.trim(),
        slug: effectiveSlug.value,
        versionMode: versionMode.value,
        pinnedVersion: versionMode.value === 'pinned' ? pinnedVersion.value : '',
        autostart: autostart.value,
        startNow: startNow.value,
        superuserEmail: superuserEmail.value.trim(),
        superuserPassword: superuserPassword.value,
    });
}
</script>

<template>
    <dialog
        class="modal"
        :class="{ 'modal-open': open }"
        @keydown.escape="!submitting && $emit('close')"
    >
        <div class="modal-box max-w-lg max-h-[90dvh] overflow-y-auto bg-base-200 border border-base-content/10 p-5 sm:p-6">
            <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                    <h3 class="font-bold text-lg text-base-content">New PocketBase Instance</h3>
                    <p class="text-xs opacity-70 mt-1">
                        Each instance is isolated in its own subfolder under <code>/data/instances/&lt;slug&gt;</code>.
                    </p>
                </div>
                <button
                    type="button"
                    class="btn btn-ghost btn-sm btn-square shrink-0"
                    aria-label="Close modal"
                    :disabled="submitting"
                    @click="$emit('close')"
                >
                    ✕
                </button>
            </div>

            <form class="mt-4 space-y-4" @submit.prevent="handleSubmit">
                <div class="form-control">
                    <label class="label py-1" for="create-instance-name"><span class="label-text font-medium">Display Name</span></label>
                    <input
                        id="create-instance-name"
                        v-model="name"
                        type="text"
                        required
                        placeholder="e.g. CRM Backend"
                        class="input input-bordered w-full bg-base-100"
                    />
                </div>

                <div class="form-control">
                    <label class="label py-1 gap-2 flex-wrap" for="create-instance-slug">
                        <span class="label-text font-medium">Subfolder / Slug</span>
                        <span class="label-text-alt font-mono opacity-70 truncate max-w-full">/data/instances/{{ effectiveSlug || 'slug' }}</span>
                    </label>
                    <input
                        id="create-instance-slug"
                        v-model="slug"
                        @input="slugEdited = true"
                        type="text"
                        required
                        pattern="^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$"
                        placeholder="crm-backend"
                        class="input input-bordered w-full font-mono bg-base-100"
                    />
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div class="form-control">
                        <label class="label py-1" for="create-instance-version-mode"><span class="label-text font-medium">Version Policy</span></label>
                        <select id="create-instance-version-mode" v-model="versionMode" class="select select-bordered w-full bg-base-100">
                            <option value="latest">Always Latest ({{ latestVersion ? `v${latestVersion}` : 'Auto' }})</option>
                            <option value="pinned">Pin Specific Version</option>
                        </select>
                    </div>

                    <div class="form-control" v-if="versionMode === 'pinned'">
                        <label class="label py-1" for="create-instance-pinned-version"><span class="label-text font-medium">PocketBase Version</span></label>
                        <select id="create-instance-pinned-version" v-model="pinnedVersion" class="select select-bordered w-full bg-base-100" required>
                            <option v-for="v in versions" :key="v.version" :value="v.version">
                                v{{ v.version }}{{ v.isDownloaded ? ' (cached)' : '' }}
                            </option>
                        </select>
                    </div>
                </div>

                <div class="divider text-xs opacity-60 my-2 h-auto whitespace-normal text-center">Initial Superuser (defaults to control-panel credentials if blank)</div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div class="form-control">
                        <label class="label py-1" for="create-instance-email"><span class="label-text">Superuser Email</span></label>
                        <input
                            id="create-instance-email"
                            v-model="superuserEmail"
                            type="email"
                            placeholder="Default if blank"
                            class="input input-bordered input-sm w-full bg-base-100"
                        />
                    </div>
                    <div class="form-control">
                        <label class="label py-1" for="create-instance-password"><span class="label-text">Password (10+ chars)</span></label>
                        <input
                            id="create-instance-password"
                            v-model="superuserPassword"
                            type="password"
                            minlength="10"
                            placeholder="Default if blank"
                            class="input input-bordered input-sm w-full bg-base-100"
                        />
                    </div>
                </div>

                <div class="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-6 pt-1">
                    <label class="label cursor-pointer justify-start gap-2.5 p-0">
                        <input v-model="autostart" type="checkbox" class="checkbox checkbox-primary checkbox-sm" />
                        <span class="label-text">Auto-start on container boot</span>
                    </label>
                    <label class="label cursor-pointer justify-start gap-2.5 p-0">
                        <input v-model="startNow" type="checkbox" class="checkbox checkbox-primary checkbox-sm" />
                        <span class="label-text">Start immediately</span>
                    </label>
                </div>

                <div v-if="error" role="alert" class="alert alert-error text-sm py-2">
                    <span>{{ error }}</span>
                </div>

                <div class="modal-action flex-col-reverse sm:flex-row gap-2">
                    <button type="button" class="btn btn-ghost w-full sm:w-auto" :disabled="submitting" @click="$emit('close')">
                        Cancel
                    </button>
                    <button type="submit" class="btn btn-primary w-full sm:w-auto" :disabled="submitting">
                        <span v-if="submitting" class="loading loading-spinner loading-xs"></span>
                        Create Instance
                    </button>
                </div>
            </form>
        </div>
        <form method="dialog" class="modal-backdrop">
            <button type="button" @click="!submitting && $emit('close')">close</button>
        </form>
    </dialog>
</template>
