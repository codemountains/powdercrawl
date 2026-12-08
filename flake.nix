{
  description = "Powdercrawl development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { nixpkgs, ... }:
    let
      # Nixpkgs 26.11 dropped x86_64-darwin.
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];

      forAllSystems =
        callback:
        builtins.listToAttrs (
          map (
            system:
            let
              pkgs = import nixpkgs {
                inherit system;
                # Terraform's Business Source License is unfree in nixpkgs.
                config.allowUnfreePredicate = pkg: nixpkgs.lib.getName pkg == "terraform";
              };
            in
            {
              name = system;
              value = callback pkgs;
            }
          ) systems
        );

      # Node.js must satisfy `engines` in package.json, and its bundled npm `devEngines`.
      # npm installs everything else, including Wrangler and Biome.
      developmentTools =
        pkgs: with pkgs; [
          deadnix
          gh
          jq
          nixfmt
          nodejs_24
          statix
          unzip
        ];
    in
    {
      devShells = forAllSystems (
        pkgs:
        let
          # No C toolchain: npm downloads prebuilt binaries, and on macOS the compiler's SDK
          # variables break Xcode command line tools such as /usr/bin/git.
          default = pkgs.mkShellNoCC {
            packages = developmentTools pkgs;
          };
        in
        {
          inherit default;

          # A separate shell, because the binary cache has no unfree packages and Nix builds
          # Terraform from source.
          infra = pkgs.mkShellNoCC {
            inputsFrom = [ default ];
            packages = [ pkgs.terraform ];
          };
        }
      );

      formatter = forAllSystems (
        pkgs:
        pkgs.writeShellApplication {
          name = "nixfmt";
          runtimeInputs = [ pkgs.nixfmt ];
          text = ''
            if [ "$#" -eq 0 ]; then
              exec nixfmt flake.nix
            fi

            exec nixfmt "$@"
          '';
        }
      );

      checks = forAllSystems (pkgs: {
        nix-quality =
          pkgs.runCommandLocal "powdercrawl-nix-quality"
            {
              nativeBuildInputs = with pkgs; [
                deadnix
                nixfmt
                statix
              ];
            }
            ''
              nixfmt --check ${./flake.nix}
              statix check ${./flake.nix}
              deadnix --fail ${./flake.nix}

              touch "$out"
            '';
      });
    };
}
