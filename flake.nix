{
  description = "distage for TypeScript";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        devShells.default = pkgs.mkShell {
          # the compiler and the test runner are development dependencies: `npm ci` installs them
          buildInputs = with pkgs; [
            nodejs_24
            nodePackages.typescript-language-server
          ];

          shellHook = ''
            echo "distage Development Environment"
            echo "Node: $(node --version)"
            echo "npm: $(npm --version)"
            echo ""
            echo "Run 'npm ci' to install dependencies"
            echo "Run 'npm run check' to type-check, test and build"
          '';
        };

        # scala-cli runs the upstream implementation when a conformance corpus is recorded:
        #   nix develop .#record -c npm run record
        devShells.record = pkgs.mkShell {
          buildInputs = with pkgs; [ nodejs_24 scala-cli ];
        };
      }
    );
}
