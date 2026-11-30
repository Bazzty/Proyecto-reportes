<?php

namespace Tests\Feature;

use App\Models\Category;
use App\Models\Report;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class ReportApiTest extends TestCase
{
    use RefreshDatabase;

    public function test_user_can_create_report_with_photo()
    {
        Storage::fake('public');

        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);

        Sanctum::actingAs($user, ['*']);

        $response = $this->postJson('/api/reports', [
            'description' => 'Basura en la vereda',
            'latitude' => -33.4569,
            'longitude' => -70.6483,
            'category_id' => $category->id,
            'photo' => UploadedFile::fake()->image('photo.jpg', 40, 30),
        ]);

        $response->assertStatus(201)
            ->assertJsonStructure([
                'id',
                'description',
                'latitude',
                'longitude',
                'photo_url',
                'status',
                'category' => ['id', 'name'],
                'user' => ['id', 'name'],
                'confirmations_count',
                'confirmed_by_me',
                'created_at',
            ]);

        $photoUrl = $response->json('photo_url');
        $this->assertStringContainsString('/storage/photos/', $photoUrl);

        $storedPath = str_replace(url('/storage/'), '', $photoUrl);
        Storage::disk('public')->assertExists(ltrim($storedPath, '/'));

        $this->assertDatabaseHas('reports', [
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Basura en la vereda',
            'status' => 'Pendiente',
        ]);
    }

    public function test_user_can_list_reports()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'escombros']);

        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Escombros en la vereda',
            'latitude' => -33.4580,
            'longitude' => -70.6500,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
        ]);

        Sanctum::actingAs($user, ['*']);

        $response = $this->getJson('/api/reports');

        $response->assertStatus(200)
            ->assertJsonCount(1)
            ->assertJsonFragment([
                'description' => 'Escombros en la vereda',
                'latitude' => -33.4580,
                'longitude' => -70.6500,
                'status' => 'Pendiente',
                'category' => ['id' => $category->id, 'name' => 'escombros'],
                'user' => ['id' => $user->id, 'name' => $user->name],
            ]);
    }

    public function test_user_can_list_own_reports_only()
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $category = Category::create(['name' => 'aguas']);

        Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Mi reporte',
            'latitude' => -33.4489,
            'longitude' => -70.6693,
            'photo_path' => 'photos/a.jpg',
            'status' => 'Pendiente',
        ]);

        Report::create([
            'validation_status' => 'valido',
            'user_id' => $other->id,
            'category_id' => $category->id,
            'description' => 'Reporte de otro usuario',
            'latitude' => -33.4500,
            'longitude' => -70.6700,
            'photo_path' => 'photos/b.jpg',
            'status' => 'Pendiente',
        ]);

        Sanctum::actingAs($user, ['*']);

        $response = $this->getJson('/api/user/reports');

        $response->assertStatus(200)
            ->assertJsonCount(1)
            ->assertJsonFragment(['description' => 'Mi reporte'])
            ->assertJsonMissing(['description' => 'Reporte de otro usuario']);
    }

    public function test_guest_can_list_reports_without_token()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'otro']);

        Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Reporte público',
            'latitude' => -41.3198,
            'longitude' => -72.9833,
            'photo_path' => null,
            'status' => 'Pendiente',
        ]);

        $this->getJson('/api/reports')
            ->assertOk()
            ->assertJsonCount(1)
            ->assertJsonFragment([
                'confirmations_count' => 0,
                'confirmed_by_me' => false,
            ]);
    }

    public function test_guest_can_view_report_detail_without_token()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);

        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Detalle público',
            'latitude' => -41.3198,
            'longitude' => -72.9833,
            'photo_path' => null,
            'status' => 'Pendiente',
        ]);

        $this->getJson("/api/reports/{$report->id}")
            ->assertOk()
            ->assertJsonFragment(['description' => 'Detalle público']);
    }

    public function test_heatmap_returns_individual_points()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);

        Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Punto 1',
            'latitude' => -33.4489,
            'longitude' => -70.6693,
            'photo_path' => 'photos/a.jpg',
            'status' => 'Pendiente',
        ]);

        Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Punto 2',
            'latitude' => -33.4600,
            'longitude' => -70.6800,
            'photo_path' => 'photos/b.jpg',
            'status' => 'Resuelto',
        ]);

        $response = $this->getJson('/api/reports/heatmap');

        $response->assertOk()
            ->assertJsonCount(2)
            ->assertJsonFragment(['latitude' => -33.4489, 'longitude' => -70.6693])
            ->assertJsonFragment(['latitude' => -33.4600, 'longitude' => -70.6800]);

        $first = $response->json()[0];
        $this->assertArrayHasKey('latitude', $first);
        $this->assertArrayHasKey('longitude', $first);
        $this->assertArrayNotHasKey('description', $first);
        $this->assertArrayNotHasKey('status', $first);
    }

    public function test_client_uuid_lookup_is_scoped_to_the_authenticated_user()
    {
        Storage::fake('public');
        $uuid = (string) Str::uuid();
        $category = Category::create(['name' => 'basura']);

        $owner = User::factory()->create();
        Sanctum::actingAs($owner, ['*']);
        $this->postJson('/api/reports', $this->validReportPayload($category, ['client_uuid' => $uuid]))
            ->assertCreated();

        // El client_uuid es único por usuario: otro usuario puede reutilizarlo y crea su propio reporte.
        $other = User::factory()->create();
        Sanctum::actingAs($other, ['*']);
        $this->postJson('/api/reports', $this->validReportPayload($category, ['client_uuid' => $uuid]))
            ->assertCreated();

        $this->assertSame(1, Report::where('user_id', $owner->id)->where('client_uuid', $uuid)->count());
        $this->assertSame(1, Report::where('user_id', $other->id)->where('client_uuid', $uuid)->count());
    }

    public function test_non_numeric_report_ids_return_404_instead_of_500()
    {
        Sanctum::actingAs(User::factory()->create());

        $this->getJson('/api/reports/abc')->assertNotFound();
        $this->getJson('/api/reports/abc/comments')->assertNotFound();
        $this->postJson('/api/reports/abc/confirm')->assertNotFound();
        $this->postJson('/api/reports/abc/comments', ['body' => 'hola'])->assertNotFound();
    }

    public function test_version_changes_when_map_data_changes()
    {
        $category = Category::create(['name' => 'basura']);
        $author = User::factory()->create();
        $version = fn () => $this->getJson('/api/reports/version')->assertOk()->json('version');

        $empty = $version();
        $this->assertSame($empty, $version());

        $report = $this->sampleReport($category, $author);
        $created = $version();
        $this->assertNotSame($empty, $created);

        $this->travel(2)->seconds();
        $report->update(['status' => 'En Progreso']);
        $changed = $version();
        $this->assertNotSame($created, $changed);

        Sanctum::actingAs(User::factory()->create());
        $this->postJson("/api/reports/{$report->id}/confirm")->assertOk();
        $this->assertNotSame($changed, $version());
    }

    public function test_version_ignores_reports_the_caller_cannot_see()
    {
        $category = Category::create(['name' => 'basura']);
        $author = User::factory()->create();
        $this->sampleReport($category, $author);
        $version = fn () => $this->getJson('/api/reports/version')->assertOk()->json('version');
        $before = $version();

        // Un pendiente ajeno no está en el mapa público: la huella del invitado no cambia.
        $pending = $this->sampleReport($category, $author);
        $pending->update(['validation_status' => 'pendiente']);
        $this->assertSame($before, $version());

        // Su autor sí lo ve (en /user/reports), así que para él la huella es distinta.
        Sanctum::actingAs($author);
        $this->assertNotSame($before, $version());
    }

    public function test_version_changes_when_another_report_changes_in_the_same_second()
    {
        $category = Category::create(['name' => 'basura']);
        $author = User::factory()->create();
        $first = $this->sampleReport($category, $author);
        $second = $this->sampleReport($category, $author);
        $version = fn () => $this->getJson('/api/reports/version')->assertOk()->json('version');

        $this->freezeSecond();
        $this->travel(5)->seconds();
        $first->update(['status' => 'En Progreso']);
        $before = $version();

        // Mismo segundo: MAX(updated_at) no cambia, pero sí cuántos reportes lo tienen.
        $second->update(['status' => 'En Progreso']);
        $this->assertNotSame($before, $version());
    }

    private function validReportPayload(Category $category, array $overrides = []): array
    {
        return array_merge([
            'description' => 'Basura en la vereda',
            'latitude' => -33.4569,
            'longitude' => -70.6483,
            'category_id' => $category->id,
            'photo' => UploadedFile::fake()->image('photo.jpg', 40, 30),
        ], $overrides);
    }

    public function test_creating_reports_is_rate_limited_per_user()
    {
        Storage::fake('public');
        $category = Category::create(['name' => 'basura']);
        Sanctum::actingAs(User::factory()->create(), ['*']);

        for ($i = 0; $i < 10; $i++) {
            $this->postJson('/api/reports', $this->validReportPayload($category))->assertCreated();
        }
        $this->postJson('/api/reports', $this->validReportPayload($category))->assertStatus(429);

        // El límite es por usuario: otra cuenta puede seguir reportando.
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $this->postJson('/api/reports', $this->validReportPayload($category))->assertCreated();
    }

    public function test_public_reads_are_rate_limited_per_ip()
    {
        $limited = false;
        for ($i = 0; $i < 601 && ! $limited; $i++) {
            $limited = $this->getJson('/api/reports/version')->status() === 429;
        }

        $this->assertTrue($limited);
        $this->assertSame(601, $i);
    }

    public function test_creating_report_is_idempotent_with_client_uuid()
    {
        Storage::fake('public');
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        Sanctum::actingAs($user, ['*']);

        $payload = $this->validReportPayload($category, ['client_uuid' => (string) Str::uuid()]);

        $first = $this->postJson('/api/reports', $payload);
        $first->assertCreated();

        $second = $this->postJson('/api/reports', $payload);
        $second->assertOk()->assertJsonPath('id', $first->json('id'));

        $this->assertDatabaseCount('reports', 1);
        $this->assertDatabaseHas('reports', [
            'id' => $first->json('id'),
            'client_uuid' => $payload['client_uuid'],
        ]);
    }

    public function test_creating_report_rejects_invalid_client_uuid()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['client_uuid' => 'no-es-uuid']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('client_uuid');
    }

    public function test_reports_are_listed_newest_first()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        $make = fn (string $description) => Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => $description,
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
        ]);
        $make('primero');
        $make('segundo');
        $make('tercero');

        $this->getJson('/api/reports')
            ->assertOk()
            ->assertJsonPath('0.description', 'tercero')
            ->assertJsonPath('2.description', 'primero');
    }

    public function test_confirmation_count_and_flag_are_computed_per_user()
    {
        $author = User::factory()->create();
        $viewer = User::factory()->create();
        $other = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $author->id,
            'category_id' => $category->id,
            'description' => 'Con confirmaciones',
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
        ]);
        $report->confirmations()->create(['user_id' => $viewer->id]);
        $report->confirmations()->create(['user_id' => $other->id]);

        Sanctum::actingAs($viewer, ['*']);
        $this->getJson('/api/reports')
            ->assertJsonPath('0.confirmations_count', 2)
            ->assertJsonPath('0.confirmed_by_me', true);

        Sanctum::actingAs($author, ['*']);
        $this->getJson("/api/reports/{$report->id}")
            ->assertJsonPath('confirmations_count', 2)
            ->assertJsonPath('confirmed_by_me', false);
    }

    public function test_creating_report_requires_authentication()
    {
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category))
            ->assertUnauthorized();
    }

    public function test_creating_report_requires_all_fields()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        foreach (['description', 'latitude', 'longitude', 'category_id', 'photo'] as $field) {
            $payload = $this->validReportPayload($category);
            unset($payload[$field]);

            $this->postJson('/api/reports', $payload)
                ->assertUnprocessable()
                ->assertJsonValidationErrors($field);
        }
    }

    public function test_creating_report_rejects_unknown_category()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['category_id' => 9999]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('category_id');
    }

    public function test_creating_report_rejects_non_numeric_coordinates()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['latitude' => 'abc']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('latitude');
    }

    public function test_creating_report_rejects_out_of_range_coordinates()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['latitude' => 91]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('latitude');

        $this->postJson('/api/reports', $this->validReportPayload($category, ['longitude' => -181]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('longitude');
    }

    public function test_creating_report_rejects_description_over_1000_chars()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['description' => str_repeat('a', 1001)]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('description');
    }

    public function test_creating_report_rejects_non_image_file()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, [
            'photo' => UploadedFile::fake()->create('doc.pdf', 100, 'application/pdf'),
        ]))->assertUnprocessable()->assertJsonValidationErrors('photo');
    }

    public function test_creating_report_rejects_photo_over_5mb()
    {
        Storage::fake('public');
        Sanctum::actingAs(User::factory()->create(), ['*']);
        $category = Category::create(['name' => 'basura']);

        $this->postJson('/api/reports', $this->validReportPayload($category, [
            'photo' => UploadedFile::fake()->create('big.jpg', 5121, 'image/jpeg'),
        ]))->assertUnprocessable()->assertJsonValidationErrors('photo');
    }

    public function test_created_report_belongs_to_authenticated_user()
    {
        Storage::fake('public');
        $user = User::factory()->create();
        $other = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        Sanctum::actingAs($user, ['*']);

        $this->postJson('/api/reports', $this->validReportPayload($category, ['user_id' => $other->id]))
            ->assertCreated();

        $this->assertDatabaseHas('reports', ['user_id' => $user->id, 'status' => 'Pendiente']);
        $this->assertDatabaseMissing('reports', ['user_id' => $other->id]);
    }

    public function test_show_returns_404_for_unknown_report()
    {
        $this->getJson('/api/reports/9999')->assertNotFound();
    }

    public function test_user_reports_requires_authentication()
    {
        $this->getJson('/api/user/reports')->assertUnauthorized();
    }

    private function makeAdmin(): User
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => Role::ADMIN])->id);

        return $admin;
    }

    private function sampleReport(Category $category, User $user): Report
    {
        return Report::create([
            'validation_status' => 'valido',
            'user_id' => $user->id,
            'category_id' => $category->id,
            'description' => 'Reporte de prueba',
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
            'validation_status' => 'valido',
        ]);
    }

    public function test_admin_can_update_report_status()
    {
        $admin = $this->makeAdmin();
        $category = Category::create(['name' => 'basura']);
        $report = $this->sampleReport($category, $admin);
        Sanctum::actingAs($admin, ['*']);

        $this->patchJson("/api/reports/{$report->id}/status", ['status' => 'Resuelto'])
            ->assertOk()
            ->assertJsonPath('status', 'Resuelto');

        $this->assertDatabaseHas('reports', ['id' => $report->id, 'status' => 'Resuelto']);
    }

    public function test_non_admin_cannot_update_report_status()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        $report = $this->sampleReport($category, $user);
        Sanctum::actingAs($user, ['*']);

        $this->patchJson("/api/reports/{$report->id}/status", ['status' => 'Resuelto'])
            ->assertForbidden();

        $this->assertDatabaseHas('reports', ['id' => $report->id, 'status' => 'Pendiente']);
    }

    public function test_update_status_rejects_invalid_value()
    {
        $admin = $this->makeAdmin();
        $category = Category::create(['name' => 'basura']);
        $report = $this->sampleReport($category, $admin);
        Sanctum::actingAs($admin, ['*']);

        $this->patchJson("/api/reports/{$report->id}/status", ['status' => 'Invalido'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('status');
    }

    public function test_update_status_requires_authentication()
    {
        $this->patchJson('/api/reports/1/status', ['status' => 'Resuelto'])->assertUnauthorized();
    }

    public function test_update_status_returns_404_for_unknown_report()
    {
        $admin = $this->makeAdmin();
        Sanctum::actingAs($admin, ['*']);

        $this->patchJson('/api/reports/9999/status', ['status' => 'Resuelto'])->assertNotFound();
    }

    public function test_update_status_requires_a_validated_report()
    {
        $admin = $this->makeAdmin();
        $category = Category::create(['name' => 'basura']);
        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $admin->id,
            'category_id' => $category->id,
            'description' => 'Pendiente de validación',
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
            'validation_status' => 'pendiente',
        ]);
        Sanctum::actingAs($admin, ['*']);

        $this->patchJson("/api/reports/{$report->id}/status", ['status' => 'Resuelto'])
            ->assertStatus(409);
    }

    public function test_update_status_records_which_admin_changed_it()
    {
        $admin = $this->makeAdmin();
        $category = Category::create(['name' => 'basura']);
        $report = $this->sampleReport($category, $admin);
        Sanctum::actingAs($admin, ['*']);

        $this->patchJson("/api/reports/{$report->id}/status", ['status' => 'Resuelto'])
            ->assertOk()
            ->assertJsonPath('status_updated_by.id', $admin->id)
            ->assertJsonPath('status_updated_by.name', $admin->name)
            ->assertJsonStructure(['status_updated_at']);

        $this->assertDatabaseHas('reports', [
            'id' => $report->id,
            'status_updated_by' => $admin->id,
        ]);
    }

    public function test_reports_of_other_users_are_readable_but_not_listed_as_mine()
    {
        $owner = User::factory()->create();
        $viewer = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $owner->id,
            'category_id' => $category->id,
            'description' => 'Reporte ajeno',
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
        ]);

        Sanctum::actingAs($viewer, ['*']);

        // Lectura pública: cualquiera ve el reporte y su detalle...
        $this->getJson("/api/reports/{$report->id}")->assertOk()->assertJsonPath('description', 'Reporte ajeno');
        $this->getJson('/api/reports')->assertJsonFragment(['description' => 'Reporte ajeno']);

        // ...pero "mis reportes" solo trae los propios.
        $this->getJson('/api/user/reports')->assertOk()->assertJsonCount(0);
    }

    public function test_no_one_can_modify_or_delete_reports_through_the_api_yet()
    {
        $owner = User::factory()->create();
        $other = User::factory()->create();
        $category = Category::create(['name' => 'basura']);
        $report = Report::create([
            'validation_status' => 'valido',
            'user_id' => $owner->id,
            'category_id' => $category->id,
            'description' => 'Reporte intocable',
            'latitude' => -33.45,
            'longitude' => -70.65,
            'photo_path' => 'photos/test.jpg',
            'status' => 'Pendiente',
        ]);

        // Hasta REP-51 no existe PATCH/PUT/DELETE: ni el dueño ni un tercero pueden alterar un reporte.
        foreach ([$owner, $other] as $user) {
            Sanctum::actingAs($user, ['*']);

            $this->patchJson("/api/reports/{$report->id}", ['status' => 'Resuelto'])->assertStatus(405);
            $this->putJson("/api/reports/{$report->id}", ['status' => 'Resuelto'])->assertStatus(405);
            $this->deleteJson("/api/reports/{$report->id}")->assertStatus(405);
        }

        $this->assertDatabaseHas('reports', ['id' => $report->id, 'status' => 'Pendiente']);
    }

    public function test_polling_sees_reports_created_after_previous_fetch()
    {
        $user = User::factory()->create();
        $category = Category::create(['name' => 'basura']);

        $first = $this->sampleReport($category, $user);

        $this->getJson('/api/reports')
            ->assertOk()
            ->assertJsonCount(1)
            ->assertJsonPath('0.id', $first->id);

        $second = $this->sampleReport($category, $user);

        $this->getJson('/api/reports')
            ->assertOk()
            ->assertJsonCount(2)
            ->assertJsonFragment(['id' => $first->id])
            ->assertJsonFragment(['id' => $second->id]);
    }
}
