<?php

namespace App\Http\Controllers;

use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

class AuthController extends Controller
{
    public function register(Request $request)
    {
        $data = $request->validate([
            'name' => 'required|string|max:255',
            'email' => 'required|email|unique:users,email',
            'password' => 'required|string|confirmed|min:8',
        ]);

        // En transacción: si falla la asignación del rol, no queda un usuario sin rol.
        $user = DB::transaction(fn () => User::create([
            'name' => $data['name'],
            'email' => $data['email'],
            'password' => Hash::make($data['password']),
        ]));

        $token = $user->createToken('auth_token')->plainTextToken;

        return response()->json([
            'user' => ['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'is_admin' => $user->isAdmin()],
            'token' => $token,
        ], 201);
    }

    public function login(Request $request)
    {
        $data = $request->validate([
            'email' => 'required|email',
            'password' => 'required|string',
        ]);

        $user = User::where('email', $data['email'])->first();

        // Con un email inexistente se verifica igual contra un hash de relleno: ambos caminos tardan lo
        // mismo y el tiempo de respuesta no revela qué emails están registrados.
        $passwordOk = Hash::check($data['password'], $user?->password ?? self::dummyHash());

        if (! $user || ! $passwordOk) {
            return response()->json(['message' => 'Credenciales incorrectas.'], 401);
        }

        $token = $user->createToken('auth_token')->plainTextToken;

        return response()->json([
            'user' => ['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'is_admin' => $user->isAdmin()],
            'token' => $token,
        ], 200);
    }

    /**
     * Hash de relleno con el mismo costo que los reales (BCRYPT_ROUNDS). Se guarda en caché: calcularlo
     * en cada request (una variable estática no sobrevive entre requests de PHP-FPM) sumaría un bcrypt
     * extra y haría que un email inexistente tardara el doble, justo lo que se quiere evitar.
     */
    private static function dummyHash(): string
    {
        $rounds = (int) config('hashing.bcrypt.rounds', 12);

        return Cache::rememberForever(
            "auth:login-dummy-hash:{$rounds}",
            fn () => Hash::make(Str::random(40), ['rounds' => $rounds])
        );
    }

    public function logout(Request $request)
    {
        $request->user()->currentAccessToken()->delete();

        return response()->json(['message' => 'Sesión cerrada correctamente.'], 200);
    }
}
