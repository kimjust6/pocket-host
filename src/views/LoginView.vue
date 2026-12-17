<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import AppIcon from '../components/layout/AppIcon.vue';

const router = useRouter();
const authStore = useAuthStore();

const email = ref('');
const password = ref('');
const confirmPassword = ref('');
const showPassword = ref(false);
const submitting = ref(false);
const error = ref('');

async function handleSubmit() {
    error.value = '';
    if (authStore.needsSetup && password.value !== confirmPassword.value) {
        error.value = 'Passwords do not match.';
        return;
    }

    submitting.value = true;
    try {
        if (authStore.needsSetup) {
            await authStore.setup(email.value.trim(), password.value);
        } else {
            await authStore.login(email.value.trim(), password.value);
        }
        router.push('/');
    } catch (err) {
        error.value = err.message || 'Authentication failed.';
    } finally {
        submitting.value = false;
    }
}
</script>

<template>
    <section class="mx-auto max-w-md px-4 py-12">
        <div class="card bg-base-200 border border-base-content/10 shadow-xl">
            <div class="card-body">
                <h1 class="card-title text-2xl font-bold text-base-content">
                    {{ authStore.needsSetup ? 'Initialize PocketHost' : 'Operator Sign In' }}
                </h1>
                <p class="text-sm opacity-75">
                    {{
                        authStore.needsSetup
                            ? 'Create the initial control-panel superuser to manage PocketBase instances.'
                            : 'Sign in with your PocketHost control-panel superuser credentials.'
                    }}
                </p>

                <form class="mt-4 space-y-4" @submit.prevent="handleSubmit">
                    <div class="form-control">
                        <label class="label py-1" for="login-email"><span class="label-text font-medium">Email</span></label>
                        <input
                            id="login-email"
                            v-model="email"
                            type="email"
                            required
                            autocomplete="email"
                            placeholder="admin@pockethost.local"
                            class="input input-bordered w-full bg-base-100"
                        />
                    </div>

                    <div class="form-control">
                        <label class="label py-1" for="login-password"><span class="label-text font-medium">Password</span></label>
                        <div class="join w-full">
                            <input
                                id="login-password"
                                v-model="password"
                                :type="showPassword ? 'text' : 'password'"
                                required
                                minlength="10"
                                :autocomplete="authStore.needsSetup ? 'new-password' : 'current-password'"
                                placeholder="••••••••••••"
                                class="input input-bordered join-item w-full bg-base-100"
                            />
                            <button
                                type="button"
                                class="btn btn-outline border-base-content/20 join-item px-3"
                                :aria-label="showPassword ? 'Hide password' : 'Show password'"
                                :aria-pressed="showPassword"
                                @click="showPassword = !showPassword"
                            >
                                <AppIcon :name="showPassword ? 'eye-off' : 'eye'" />
                            </button>
                        </div>
                    </div>

                    <div v-if="authStore.needsSetup" class="form-control">
                        <label class="label py-1" for="login-confirm-password"><span class="label-text font-medium">Confirm Password</span></label>
                        <input
                            id="login-confirm-password"
                            v-model="confirmPassword"
                            :type="showPassword ? 'text' : 'password'"
                            required
                            minlength="10"
                            autocomplete="new-password"
                            placeholder="••••••••••••"
                            class="input input-bordered w-full bg-base-100"
                        />
                    </div>

                    <div v-if="error" role="alert" class="alert alert-error text-sm py-2">
                        <span>{{ error }}</span>
                    </div>

                    <button type="submit" class="btn btn-primary w-full" :disabled="submitting">
                        <span v-if="submitting" class="loading loading-spinner loading-xs"></span>
                        {{ authStore.needsSetup ? 'Create Superuser & Continue' : 'Sign In' }}
                    </button>
                </form>
            </div>
        </div>
    </section>
</template>
